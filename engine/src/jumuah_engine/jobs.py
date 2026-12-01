"""Persistent job queue: sqlite (WAL), one commit per state transition.

A job is an ordered list of step names. Each completed step is persisted, so a
job interrupted by a crash resumes at the first step not yet done.
"""

from __future__ import annotations

import json
import sqlite3
import threading
import uuid
from collections.abc import Callable
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

RESUMABLE = ("queued", "running", "paused")

_SCHEMA = """
CREATE TABLE IF NOT EXISTS jobs (
    job_id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    project_id TEXT NOT NULL,
    steps TEXT NOT NULL,
    done_steps TEXT NOT NULL DEFAULT '[]',
    state TEXT NOT NULL DEFAULT 'queued',
    error TEXT,
    seq INTEGER NOT NULL
)
"""


@dataclass
class JobRecord:
    job_id: str
    kind: str
    project_id: str
    steps: list[str]
    done_steps: list[str]
    state: str
    error: str | None = None

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)


class JobStore:
    def __init__(self, db_path: str | Path):
        self._lock = threading.RLock()
        self._db = sqlite3.connect(str(db_path), check_same_thread=False)
        self._db.execute("PRAGMA journal_mode=WAL")
        self._db.execute(_SCHEMA)
        self._db.commit()

    _COLS = "job_id, kind, project_id, steps, done_steps, state, error"

    @staticmethod
    def _row(r: tuple) -> JobRecord:
        return JobRecord(r[0], r[1], r[2], json.loads(r[3]), json.loads(r[4]), r[5], r[6])

    def submit(self, kind: str, project_id: str, steps: list[str]) -> str:
        job_id = uuid.uuid4().hex
        with self._lock:
            seq = self._db.execute("SELECT COALESCE(MAX(seq), 0) + 1 FROM jobs").fetchone()[0]
            self._db.execute(
                "INSERT INTO jobs (job_id, kind, project_id, steps, seq) VALUES (?,?,?,?,?)",
                (job_id, kind, project_id, json.dumps(list(steps)), seq))
            self._db.commit()
        return job_id

    def get(self, job_id: str) -> JobRecord:
        with self._lock:
            r = self._db.execute(
                f"SELECT {self._COLS} FROM jobs WHERE job_id=?", (job_id,)).fetchone()
        if r is None:
            raise KeyError(f"unknown job: {job_id}")
        return self._row(r)

    def mark_step_done(self, job_id: str, step: str) -> None:
        with self._lock:
            rec = self.get(job_id)
            if step not in rec.done_steps:
                rec.done_steps.append(step)
            self._db.execute("UPDATE jobs SET done_steps=? WHERE job_id=?",
                             (json.dumps(rec.done_steps), job_id))
            self._db.commit()

    def set_state(self, job_id: str, state: str, error: str | None = None) -> None:
        with self._lock:
            self._db.execute("UPDATE jobs SET state=?, error=? WHERE job_id=?",
                             (state, error, job_id))
            self._db.commit()

    def resumable(self) -> list[JobRecord]:
        q = ",".join("?" * len(RESUMABLE))
        with self._lock:
            rows = self._db.execute(
                f"SELECT {self._COLS} FROM jobs WHERE state IN ({q}) ORDER BY seq",
                RESUMABLE).fetchall()
        return [self._row(r) for r in rows]


Handler = Callable[[JobRecord, str, Callable[[float, str], None]], None]


class Runner:
    def __init__(self, store: JobStore, handlers: dict[str, Handler],
                 notify: Callable[[str, dict[str, Any]], None]):
        self.store = store
        self.handlers = handlers
        self.notify = notify
        self._cancelled: set[str] = set()
        self._active: set[str] = set()
        self._lock = threading.Lock()

    def cancel(self, job_id: str) -> None:
        with self._lock:
            self._cancelled.add(job_id)
            running_here = job_id in self._active
        if not running_here and self.store.get(job_id).state in RESUMABLE:
            self.store.set_state(job_id, "cancelled")

    def _is_cancelled(self, job_id: str) -> bool:
        with self._lock:
            return job_id in self._cancelled

    def run(self, job_id: str) -> None:
        """Run (or resume) a job synchronously. Use `start` for a worker thread.

        Only `Exception` is caught per step; a `SystemExit`/crash leaves the job
        in `running` with completed steps persisted, ready for `resume_all`.
        """
        with self._lock:
            if job_id in self._active:
                return
            self._active.add(job_id)
        try:
            self._run(job_id)
        finally:
            with self._lock:
                self._active.discard(job_id)

    def _run(self, job_id: str) -> None:
        rec = self.store.get(job_id)
        if rec.state not in RESUMABLE:
            return
        handler = self.handlers.get(rec.kind)
        if handler is None:
            self.store.set_state(job_id, "failed", f"no handler for kind: {rec.kind}")
            return
        self.store.set_state(job_id, "running")
        total = len(rec.steps)
        for i, step in enumerate(rec.steps):
            if self._is_cancelled(job_id):
                self.store.set_state(job_id, "cancelled")
                return
            if step in self.store.get(job_id).done_steps:
                continue

            def progress(p: float, message: str = "", _step: str = step) -> None:
                self.notify("job.progress", {"job_id": job_id, "step": _step,
                                             "progress": max(0.0, min(1.0, float(p))),
                                             "message": message})

            try:
                handler(self.store.get(job_id), step, progress)
            except Exception as e:  # noqa: BLE001 - recorded on the job
                self.store.set_state(job_id, "failed", f"{type(e).__name__}: {e}")
                return
            self.store.mark_step_done(job_id, step)
            self.notify("job.progress", {"job_id": job_id, "step": step,
                                         "progress": (i + 1) / total, "message": "step done"})
        if self._is_cancelled(job_id):
            self.store.set_state(job_id, "cancelled")
        else:
            self.store.set_state(job_id, "done")

    def start(self, job_id: str) -> threading.Thread:
        t = threading.Thread(target=self.run, args=(job_id,), daemon=True,
                             name=f"job-{job_id[:8]}")
        t.start()
        return t

    def resume_all(self) -> list[threading.Thread]:
        with self._lock:
            active = set(self._active)
        return [self.start(r.job_id) for r in self.store.resumable()
                if r.job_id not in active]
