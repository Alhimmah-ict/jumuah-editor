"""Minimal JSON-RPC 2.0 server over line-delimited UTF-8 JSON (stdio)."""

from __future__ import annotations

import inspect
import json
import sys
import threading
from collections.abc import Callable
from typing import Any, TextIO

PARSE_ERROR = -32700
INVALID_REQUEST = -32600
METHOD_NOT_FOUND = -32601
INVALID_PARAMS = -32602
SERVER_ERROR = -32000


def log(msg: str) -> None:
    """Logs go to stderr only; stdout is reserved for protocol frames."""
    print(msg, file=sys.stderr, flush=True)


def _scrub(text: str, secrets: Any) -> str:
    if isinstance(secrets, dict):
        for v in secrets.values():
            if isinstance(v, str) and v:
                text = text.replace(v, "***")
    return text


class Server:
    def __init__(self, registry: dict[str, Callable[..., Any]], stdin: TextIO, stdout: TextIO):
        self.registry = registry
        self.stdin = stdin
        self.stdout = stdout
        self._lock = threading.Lock()

    def _write(self, obj: dict[str, Any]) -> None:
        line = json.dumps(obj, ensure_ascii=False, separators=(",", ":")) + "\n"
        with self._lock:
            self.stdout.write(line)
            self.stdout.flush()

    def notify(self, method: str, params: dict[str, Any]) -> None:
        self._write({"jsonrpc": "2.0", "method": method, "params": params})

    def _error(self, id_: Any, code: int, message: str, data: Any = None) -> None:
        err: dict[str, Any] = {"code": code, "message": message}
        if data is not None:
            err["data"] = data
        self._write({"jsonrpc": "2.0", "id": id_, "error": err})

    def serve(self) -> None:
        for raw in self.stdin:
            raw = raw.strip()
            if not raw:
                continue
            try:
                msg = json.loads(raw)
            except json.JSONDecodeError:
                self._error(None, PARSE_ERROR, "Parse error")
                continue
            self._handle(msg)

    def _handle(self, msg: Any) -> None:
        if not isinstance(msg, dict) or not isinstance(msg.get("method"), str):
            self._error(msg.get("id") if isinstance(msg, dict) else None,
                        INVALID_REQUEST, "Invalid Request")
            return
        has_id = "id" in msg
        id_ = msg.get("id")
        method = msg["method"]
        params = msg.get("params", {})
        secrets = None
        if isinstance(params, dict) and "_secrets" in params:
            params = dict(params)
            secrets = params.pop("_secrets")  # popped before any logging
        log(f"rpc {method} params={list(params) if isinstance(params, dict) else '[...]'}")
        fn = self.registry.get(method)
        if fn is None:
            if has_id:
                self._error(id_, METHOD_NOT_FOUND, f"Method not found: {method}")
            return
        if not isinstance(params, (dict, list)):
            if has_id:
                self._error(id_, INVALID_PARAMS, "Invalid params: must be object or array")
            return
        kwargs = dict(params) if isinstance(params, dict) else {}
        args = params if isinstance(params, list) else []
        if secrets is not None:
            kwargs["secrets"] = secrets
        try:
            inspect.signature(fn).bind(*args, **kwargs)
        except TypeError as e:
            if has_id:
                self._error(id_, INVALID_PARAMS, "Invalid params",
                            {"type": "TypeError", "message": _scrub(str(e), secrets)})
            return
        try:
            result = fn(*args, **kwargs)
        except Exception as e:  # noqa: BLE001 - boundary: report, never crash
            log(f"rpc {method} failed: {type(e).__name__}")
            if has_id:
                self._error(id_, SERVER_ERROR, _scrub(str(e), secrets) or type(e).__name__,
                            {"type": type(e).__name__})
            return
        if has_id:
            try:
                self._write({"jsonrpc": "2.0", "id": id_, "result": result})
            except (TypeError, ValueError) as e:  # result is not JSON-serializable
                self._error(id_, SERVER_ERROR, _scrub(str(e), secrets) or "TypeError",
                            {"type": "TypeError"})
