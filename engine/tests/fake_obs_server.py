"""Fake obs-websocket v5 server for tests (Hello/Identify SHA-256 auth, a few requests,
RecordStateChanged events). Runs on a background thread; port 0 picks a free port."""

from __future__ import annotations

import base64
import hashlib
import json
import threading
from typing import Any

from websockets.exceptions import ConnectionClosed
from websockets.sync.server import serve

OUTPUTS_SUB = 1 << 6
SALT = "lM1GncleQOaCu9lT1yeUZhFYnqhsLLP1G5lAGo3ixaI="
CHALLENGE = "+IxH4CnCiqpX1rM9scsNynZzbOe4KhDeYcTNS3PDaeY="


def expected_auth(password: str, salt: str = SALT, challenge: str = CHALLENGE) -> str:
    secret = base64.b64encode(hashlib.sha256((password + salt).encode()).digest())
    return base64.b64encode(hashlib.sha256(secret + challenge.encode()).digest()).decode()


class FakeObs:
    def __init__(self, password: str = "hunter2-secret", *, streaming: bool = False,
                 recording: bool = False, record_directory: str = "C:/Rec",
                 profile_params: dict[tuple[str, str], str | None] | None = None):
        self.password = password
        self.streaming = streaming
        self.recording = recording
        self.record_directory = record_directory
        self.profile_params = profile_params or {}
        self.requests: list[str] = []
        self.require_auth = True
        self.hang_on: str | None = None  # never answer this request type
        self._conns: list[Any] = []
        self._subscribed: list[Any] = []
        self._lock = threading.Lock()
        self._server = serve(self._handle, "127.0.0.1", 0)
        self.port: int = self._server.socket.getsockname()[1]
        self._thread = threading.Thread(target=self._server.serve_forever, daemon=True)

    def start(self) -> FakeObs:
        self._thread.start()
        return self

    def stop(self) -> None:
        self._server.shutdown()
        self._thread.join(timeout=5)

    def __enter__(self):
        return self.start()

    def __exit__(self, *exc: object) -> None:
        self.stop()

    def emit_record_state(self, state: str, path: str | None) -> None:
        msg = json.dumps({"op": 5, "d": {
            "eventType": "RecordStateChanged", "eventIntent": OUTPUTS_SUB,
            "eventData": {"outputActive": state.endswith("STARTED"),
                          "outputState": state, "outputPath": path}}})
        with self._lock:
            conns = list(self._subscribed)
        for c in conns:
            try:
                c.send(msg)
            except ConnectionClosed:
                pass

    def _respond(self, d: dict[str, Any]) -> dict[str, Any]:
        rt = d["requestType"]
        self.requests.append(rt)
        data: dict[str, Any] | None
        if rt == "GetVersion":
            data = {"obsVersion": "30.2.0", "obsWebSocketVersion": "5.5.0", "rpcVersion": 1}
        elif rt == "GetStreamStatus":
            data = {"outputActive": self.streaming, "outputReconnecting": False}
        elif rt == "GetRecordStatus":
            data = {"outputActive": self.recording, "outputPaused": False}
        elif rt == "GetRecordDirectory":
            data = {"recordDirectory": self.record_directory}
        elif rt == "GetProfileParameter":
            rd = d.get("requestData", {})
            key = (rd.get("parameterCategory"), rd.get("parameterName"))
            data = {"parameterValue": self.profile_params.get(key),
                    "defaultParameterValue": None}
        else:
            return {"op": 7, "d": {"requestType": rt, "requestId": d["requestId"],
                                   "requestStatus": {"result": False, "code": 204,
                                                     "comment": "unknown request"}}}
        return {"op": 7, "d": {"requestType": rt, "requestId": d["requestId"],
                               "requestStatus": {"result": True, "code": 100},
                               "responseData": data}}

    def drop_connections(self) -> None:
        with self._lock:
            conns = list(self._conns)
        for c in conns:
            try:
                c.close()
            except Exception:  # noqa: BLE001, S110
                pass

    def _handle(self, conn: Any) -> None:
        with self._lock:
            self._conns.append(conn)
        hello: dict[str, Any] = {"obsWebSocketVersion": "5.5.0", "rpcVersion": 1}
        if self.require_auth:
            hello["authentication"] = {"challenge": CHALLENGE, "salt": SALT}
        conn.send(json.dumps({"op": 0, "d": hello}))
        try:
            ident = json.loads(conn.recv())
            if ident.get("op") != 1 or (self.require_auth and ident["d"].get(
                    "authentication") != expected_auth(self.password)):
                conn.close(4009, "Authentication failed.")
                return
            if ident["d"].get("eventSubscriptions", 0) & OUTPUTS_SUB:
                with self._lock:
                    self._subscribed.append(conn)
            conn.send(json.dumps({"op": 2, "d": {"negotiatedRpcVersion": 1}}))
            for raw in conn:
                msg = json.loads(raw)
                if msg.get("op") == 6 and msg["d"].get("requestType") != self.hang_on:
                    conn.send(json.dumps(self._respond(msg["d"])))
        except ConnectionClosed:
            pass
        finally:
            with self._lock:
                if conn in self._conns:
                    self._conns.remove(conn)
                if conn in self._subscribed:
                    self._subscribed.remove(conn)
