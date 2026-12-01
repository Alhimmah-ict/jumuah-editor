"""Built-in engine methods and the default registry."""

from __future__ import annotations

import os
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

from . import __version__
from .jobs import Handler, JobStore, Runner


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


def jobs_registry(
    notify: Callable[[str, dict[str, Any]], None],
    handlers: dict[str, Handler] | None = None,
    data_dir: str | Path | None = None,
) -> dict[str, Callable[..., Any]]:
    """jobs.* RPC methods. The sqlite DB (jobs.db) lives in `data_dir`, else the
    JUMUAH_DATA_DIR env var, else the current working directory. Opened lazily."""
    state: dict[str, Any] = {}

    def runner() -> Runner:
        if "runner" not in state:
            base = Path(data_dir or os.environ.get("JUMUAH_DATA_DIR") or os.getcwd())
            base.mkdir(parents=True, exist_ok=True)
            store = JobStore(base / "jobs.db")
            state["runner"] = Runner(store, handlers or {}, notify)
        return state["runner"]

    def submit(kind: str, project_id: str, steps: list[str]) -> dict[str, Any]:
        r = runner()
        job_id = r.store.submit(kind, project_id, steps)
        r.start(job_id)
        return {"job_id": job_id}

    def status(job_id: str) -> dict[str, Any]:
        return runner().store.get(job_id).to_dict()

    def cancel(job_id: str) -> dict[str, Any]:
        runner().cancel(job_id)
        return {"ok": True}

    def resume_all() -> dict[str, Any]:
        return {"resumed": len(runner().resume_all())}

    return {"jobs.submit": submit, "jobs.status": status, "jobs.cancel": cancel,
            "jobs.resume_all": resume_all}


def default_registry(
    notify: Callable[[str, dict[str, Any]], None] | None = None,
    handlers: dict[str, Handler] | None = None,
    data_dir: str | Path | None = None,
) -> dict[str, Callable[..., Any]]:
    reg: dict[str, Callable[..., Any]] = {"engine.ping": ping, "engine.selftest": selftest}
    reg.update(jobs_registry(notify or (lambda m, p: None), handlers, data_dir))
    return reg
