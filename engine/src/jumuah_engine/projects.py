"""Project library: one folder per Friday recording, artifacts by opaque ID.

The original recording is never modified or moved: it is registered as a
`source` artifact holding an EXTERNAL path. Every other artifact is a relative
path that must stay inside its project directory.
"""

from __future__ import annotations

import hashlib
import json
import re
import shutil
import sqlite3
import threading
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, date, datetime
from pathlib import Path, PurePosixPath, PureWindowsPath
from typing import Any

_HEAD_BYTES = 1024 * 1024

_SCHEMA = """
CREATE TABLE IF NOT EXISTS projects (
    project_id TEXT PRIMARY KEY,
    friday_date TEXT NOT NULL,
    folder TEXT NOT NULL UNIQUE,
    content_key TEXT NOT NULL,
    duration_s REAL NOT NULL,
    added_at TEXT NOT NULL,
    seq INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS projects_key ON projects (content_key);
CREATE TABLE IF NOT EXISTS artifacts (
    artifact_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    path TEXT NOT NULL,
    external INTEGER NOT NULL DEFAULT 0,
    seq INTEGER NOT NULL
);
"""


def content_key(path: str | Path, duration_s: float) -> str:
    """sha256 of the first 1 MiB + ':' + duration to one decimal."""
    with open(path, "rb") as f:
        head = f.read(_HEAD_BYTES)
    return f"{hashlib.sha256(head).hexdigest()}:{duration_s:.1f}"


@dataclass
class Project:
    project_id: str
    friday_date: str
    dir: Path
    content_key: str
    duration_s: float
    added_at: str
    artifacts: list[dict[str, str]] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        """RPC view: opaque IDs only, no filesystem paths."""
        return {
            "project_id": self.project_id,
            "friday_date": self.friday_date,
            "folder": self.dir.name,
            "content_key": self.content_key,
            "duration_s": self.duration_s,
            "added_at": self.added_at,
            "artifacts": [dict(a) for a in self.artifacts],
        }


class Library:
    def __init__(self, root: str | Path, db: str | Path,
                 probe_duration: Callable[[Path], float]):
        self.root = Path(root)
        self.probe_duration = probe_duration
        self._lock = threading.RLock()
        self.root.mkdir(parents=True, exist_ok=True)
        Path(db).parent.mkdir(parents=True, exist_ok=True)
        self._db = sqlite3.connect(str(db), check_same_thread=False)
        self._db.execute("PRAGMA journal_mode=WAL")
        self._db.executescript(_SCHEMA)
        self._db.commit()

    # -- helpers ---------------------------------------------------------
    _COLS = "project_id, friday_date, folder, content_key, duration_s, added_at"

    def _project(self, row: tuple) -> Project:
        pid = row[0]
        arts = [
            {"artifact_id": r[0], "kind": r[1]}
            for r in self._db.execute(
                "SELECT artifact_id, kind FROM artifacts WHERE project_id=? ORDER BY seq",
                (pid,))
        ]
        return Project(pid, row[1], self.root / row[2], row[3], row[4], row[5], arts)

    def _next_seq(self, table: str) -> int:
        return self._db.execute(f"SELECT COALESCE(MAX(seq), 0) + 1 FROM {table}").fetchone()[0]

    def _new_dir(self, friday: str) -> Path:
        n = 1
        while True:
            name = friday if n == 1 else f"{friday}-{n}"
            d = self.root / name
            try:
                d.mkdir(parents=True, exist_ok=False)
                return d
            except FileExistsError:
                n += 1

    # -- public API ------------------------------------------------------
    def create_from_source(self, source_path: str | Path, friday_date: str, *,
                           duration_s: float | None = None) -> Project:
        if not isinstance(friday_date, str) or not re.fullmatch(r"\d{4}-\d{2}-\d{2}",
                                                                friday_date):
            raise ValueError(f"friday_date must be YYYY-MM-DD: {friday_date!r}")
        try:
            date.fromisoformat(friday_date)
        except ValueError:
            raise ValueError(f"friday_date must be YYYY-MM-DD: {friday_date!r}") from None
        src = Path(source_path).resolve()
        if not src.is_file():
            raise FileNotFoundError(f"source recording not found: {src.name}")
        if duration_s is None:
            duration_s = float(self.probe_duration(src))  # read-only on the original
        key = content_key(src, duration_s)
        pid = uuid.uuid4().hex
        added = datetime.now(UTC).isoformat()
        with self._lock:
            d = self._new_dir(friday_date)
            try:
                with self._db:  # one transaction: both rows or neither
                    self._db.execute(
                        "INSERT INTO projects (project_id, friday_date, folder, content_key, "
                        "duration_s, added_at, seq) VALUES (?,?,?,?,?,?,?)",
                        (pid, friday_date, d.name, key, duration_s, added,
                         self._next_seq("projects")))
                    self._db.execute(
                        "INSERT INTO artifacts (artifact_id, project_id, kind, path, "
                        "external, seq) VALUES (?,?,?,?,1,?)",
                        (uuid.uuid4().hex, pid, "source", str(src),
                         self._next_seq("artifacts")))
                (d / "source.json").write_text(
                    json.dumps({"path": str(src), "content_key": key,
                                "duration_s": duration_s, "added_at": added},
                               ensure_ascii=False, indent=2),
                    encoding="utf-8")
            except BaseException:
                with self._db:
                    self._db.execute("DELETE FROM artifacts WHERE project_id=?", (pid,))
                    self._db.execute("DELETE FROM projects WHERE project_id=?", (pid,))
                shutil.rmtree(d, ignore_errors=True)
                raise
            return self.get(pid)

    def import_source(self, source_path: str | Path,
                      friday_date: str) -> tuple[Project, bool]:
        """Probe once, dedupe under the library lock, else create. -> (project, duplicate)."""
        src = Path(source_path)
        duration = float(self.probe_duration(src))
        key = content_key(src, duration)
        with self._lock:
            dup = self.find_duplicate(key)
            if dup is not None:
                return dup, True
            return self.create_from_source(src, friday_date, duration_s=duration), False

    def get(self, project_id: str) -> Project:
        with self._lock:
            row = self._db.execute(
                f"SELECT {self._COLS} FROM projects WHERE project_id=?",
                (project_id,)).fetchone()
            if row is None:
                raise KeyError(f"unknown project: {project_id}")
            return self._project(row)

    def list(self) -> list[Project]:
        with self._lock:
            rows = self._db.execute(
                f"SELECT {self._COLS} FROM projects ORDER BY seq").fetchall()
            return [self._project(r) for r in rows]

    def find_duplicate(self, key: str) -> Project | None:
        with self._lock:
            row = self._db.execute(
                f"SELECT {self._COLS} FROM projects WHERE content_key=? ORDER BY seq LIMIT 1",
                (key,)).fetchone()
            return self._project(row) if row else None

    @staticmethod
    def _inside(project_dir: Path, rel_path: str) -> Path:
        if not isinstance(rel_path, str) or not rel_path.strip():
            raise ValueError("artifact path must be a non-empty relative path")
        win = PureWindowsPath(rel_path)
        if (win.is_absolute() or win.drive or PurePosixPath(rel_path).is_absolute()
                or rel_path.startswith(("/", "\\"))):
            raise ValueError("artifact path must be relative")
        if ".." in rel_path.replace("\\", "/").split("/"):
            raise ValueError("artifact path escapes the project directory")
        base = project_dir.resolve()
        target = (base / rel_path).resolve()
        if target != base and base not in target.parents:
            raise ValueError("artifact path escapes the project directory")
        return target

    def add_artifact(self, project_id: str, kind: str, rel_path: str) -> str:
        if kind == "source":
            raise ValueError("source artifacts are created only with the project")
        proj = self.get(project_id)
        self._inside(proj.dir, rel_path)
        aid = uuid.uuid4().hex
        with self._lock:
            self._db.execute(
                "INSERT INTO artifacts (artifact_id, project_id, kind, path, external, seq) "
                "VALUES (?,?,?,?,0,?)",
                (aid, project_id, kind, rel_path, self._next_seq("artifacts")))
            self._db.commit()
        return aid

    def resolve(self, project_id: str, artifact_id: str) -> Path:
        proj = self.get(project_id)
        with self._lock:
            row = self._db.execute(
                "SELECT path, external FROM artifacts WHERE artifact_id=? AND project_id=?",
                (artifact_id, project_id)).fetchone()
        if row is None:
            raise KeyError(f"unknown artifact: {artifact_id}")
        path, external = row
        if external:  # only `source` is external
            return Path(path)
        return self._inside(proj.dir, path)
