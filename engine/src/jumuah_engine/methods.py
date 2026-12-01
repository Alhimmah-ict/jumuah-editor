"""Built-in engine methods and the default registry."""

from __future__ import annotations

import sys
from collections.abc import Callable
from typing import Any

from . import __version__


def ping() -> dict[str, Any]:
    return {"ok": True, "version": __version__}


def selftest() -> dict[str, Any]:
    checks: dict[str, bool] = {}
    checks["python_312"] = sys.version_info[:2] == (3, 12)
    checks["stdout_utf8"] = (getattr(sys.stdout, "encoding", "") or "").lower().replace(
        "-", "") == "utf8"
    checks["stdin_utf8"] = (getattr(sys.stdin, "encoding", "") or "").lower().replace(
        "-", "") == "utf8"
    return {"ok": all(checks.values()), "checks": checks}


def default_registry() -> dict[str, Callable[..., Any]]:
    return {"engine.ping": ping, "engine.selftest": selftest}
