"""Minimal obs-websocket v5 client (Hello/Identify handshake, requests, events).

In-house replacement for obsws-python (GPL-3.0). One connection serves both requests and
events. The password and the derived authentication string are never logged, never put in
an exception message and never appear in repr(); errors carry only a request type, a status
code or an exception type name. Every socket operation is bounded by `timeout`.
"""

from __future__ import annotations

import base64
import hashlib
import json
import threading
import uuid
from collections.abc import Callable
from typing import Any

import websocket

OP_HELLO, OP_IDENTIFY, OP_IDENTIFIED, OP_EVENT, OP_REQUEST, OP_RESPONSE = 0, 1, 2, 5, 6, 7
RPC_VERSION = 1
_POLL_S = 0.5  # reader wake-up interval so close() is noticed promptly

EventCallback = Callable[[str, dict[str, Any]], None]


class ObsWsError(Exception):
    """Handshake/request/connection failure. Messages never contain the password."""


def _auth_string(password: str, salt: str, challenge: str) -> str:
    secret = base64.b64encode(hashlib.sha256((password + salt).encode()).digest())
    return base64.b64encode(hashlib.sha256(secret + challenge.encode()).digest()).decode()


class _Pending:
    __slots__ = ("event", "reply")

    def __init__(self) -> None:
        self.event = threading.Event()
        self.reply: dict[str, Any] | None = None


class ObsWs:
    def __init__(self, host: str, port: int, password: str, *, event_subscriptions: int = 0,
                 on_event: EventCallback | None = None, timeout: float = 5.0):
        self.host, self.port = host, port
        self._timeout = timeout
        self._on_event = on_event
        self._lock = threading.Lock()
        self._send_lock = threading.Lock()
        self._pending: dict[str, _Pending] = {}
        self._closed = False
        self._ws: Any = None
        self._reader: threading.Thread | None = None
        try:
            self._ws = websocket.create_connection(f"ws://{host}:{port}", timeout=timeout)
            self._handshake(password, event_subscriptions)
        except Exception as e:  # noqa: BLE001 - never chain: messages may echo settings
            self._shutdown()
            if isinstance(e, ObsWsError):
                raise ObsWsError(str(e)) from None
            raise ObsWsError(f"could not connect to OBS ({type(e).__name__})") from None
        self._ws.settimeout(_POLL_S)
        self._reader = threading.Thread(target=self._read_loop, daemon=True)
        self._reader.start()

    def __repr__(self) -> str:
        return f"ObsWs({self.host!r}, {self.port!r})"

    # -- handshake --------------------------------------------------------------
    def _handshake(self, password: str, subs: int) -> None:
        hello = json.loads(self._ws.recv())
        if hello.get("op") != OP_HELLO:
            raise ObsWsError("unexpected message from OBS (expected Hello)")
        ident: dict[str, Any] = {"rpcVersion": RPC_VERSION, "eventSubscriptions": subs}
        auth = hello.get("d", {}).get("authentication")
        if auth:
            ident["authentication"] = _auth_string(password, auth["salt"], auth["challenge"])
        self._ws.send(json.dumps({"op": OP_IDENTIFY, "d": ident}))
        try:
            raw = self._ws.recv()
        except websocket.WebSocketException:
            raw = ""
        if not raw:  # OBS closes the socket (code 4009) when authentication fails
            raise ObsWsError("OBS rejected the connection (authentication failed?)")
        reply = json.loads(raw)
        if reply.get("op") != OP_IDENTIFIED:
            raise ObsWsError("OBS did not accept the connection")

    # -- reader -----------------------------------------------------------------
    def _read_loop(self) -> None:
        try:
            while not self._closed:
                try:
                    raw = self._ws.recv()
                except websocket.WebSocketTimeoutException:
                    continue
                if not raw:
                    break
                self._dispatch(json.loads(raw))
        except Exception:  # noqa: BLE001, S110 - any failure means the connection is gone
            pass
        finally:
            self._fail_all()

    def _dispatch(self, msg: dict[str, Any]) -> None:
        op, d = msg.get("op"), msg.get("d") or {}
        if op == OP_RESPONSE:
            with self._lock:
                p = self._pending.get(d.get("requestId"))
            if p is not None:
                p.reply = d
                p.event.set()
        elif op == OP_EVENT and self._on_event is not None:
            try:
                self._on_event(d.get("eventType", ""), d.get("eventData") or {})
            except Exception:  # noqa: BLE001, S110 - a bad callback must not kill the reader
                pass

    def _fail_all(self) -> None:
        with self._lock:
            self._closed = True
            pending = list(self._pending.values())
        for p in pending:
            p.event.set()  # reply stays None -> request() raises

    # -- requests ---------------------------------------------------------------
    def request(self, request_type: str, data: dict[str, Any] | None = None) -> dict[str, Any]:
        rid = uuid.uuid4().hex
        p = _Pending()
        with self._lock:
            if self._closed:
                raise ObsWsError("not connected to OBS")
            self._pending[rid] = p
        try:
            d: dict[str, Any] = {"requestType": request_type, "requestId": rid}
            if data:
                d["requestData"] = data
            try:
                with self._send_lock:
                    self._ws.send(json.dumps({"op": OP_REQUEST, "d": d}))
            except Exception:  # noqa: BLE001
                raise ObsWsError(f"{request_type} could not be sent") from None
            if not p.event.wait(self._timeout):
                raise ObsWsError(f"{request_type} timed out")
            if p.reply is None:
                raise ObsWsError(f"{request_type} failed (connection lost)")
        finally:
            with self._lock:
                self._pending.pop(rid, None)
        status = p.reply.get("requestStatus") or {}
        if not status.get("result"):
            raise ObsWsError(f"{request_type} failed (code {status.get('code')})")
        return p.reply.get("responseData") or {}

    # -- teardown ---------------------------------------------------------------
    def _shutdown(self) -> None:
        self._closed = True
        ws = self._ws
        if ws is not None:
            try:
                ws.close(timeout=1)
            except Exception:  # noqa: BLE001, S110
                pass
            try:
                ws.shutdown()  # make sure the TCP socket is really closed
            except Exception:  # noqa: BLE001, S110
                pass

    def close(self) -> None:
        self._shutdown()
        self._fail_all()
        r = self._reader
        if r is not None and r is not threading.current_thread():
            r.join(timeout=2)
