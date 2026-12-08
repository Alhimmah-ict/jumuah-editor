"""Built-in engine methods and the default registry."""

from __future__ import annotations

import os
import sys
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

from . import __version__, ffmpeg_tools, labels, obs
from .jobs import Handler, JobStore, Runner
from .projects import Library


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
    init_lock = threading.Lock()

    def runner() -> Runner:
        with init_lock:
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


def _no_ffprobe(_path: Path) -> float:
    raise NotImplementedError("ffprobe not configured")


def _data_base(data_dir: str | Path | None) -> Path:
    return Path(data_dir or os.environ.get("JUMUAH_DATA_DIR") or os.getcwd())


def make_probe(data_dir: str | Path | None = None) -> Callable[[Path], float]:
    """Duration probe: real ffprobe once <data dir>/ffmpeg/paths.json exists (checked
    on every call, so an install after startup is picked up), else not configured."""
    def probe(path: Path) -> float:
        ffdir = _data_base(data_dir) / "ffmpeg"
        try:
            ffprobe = ffmpeg_tools.load_paths(ffdir)[1]
        except FileNotFoundError:  # absent or partial install
            return _no_ffprobe(path)
        return ffmpeg_tools.ffprobe_duration(ffprobe, path)
    return probe


CAPABILITY_FILTERS = ("arnndn", "subtitles", "loudnorm")


def ffmpeg_registry(data_dir: str | Path | None = None) -> dict[str, Callable[..., Any]]:
    """ffmpeg.capabilities -> {encoders, filters}, from real test encodes. Cached after
    the first successful probe."""
    state: dict[str, Any] = {}
    lock = threading.Lock()

    def capabilities() -> dict[str, Any]:
        with lock:
            # Cached for the engine's lifetime on purpose: probing runs several real
            # encodes. A reinstall/upgrade takes effect after an engine restart.
            if "caps" not in state:
                try:
                    ffm, _ = ffmpeg_tools.load_paths(_data_base(data_dir) / "ffmpeg")
                except FileNotFoundError:
                    raise NotImplementedError("ffmpeg not configured") from None
                state["caps"] = {
                    "encoders": ffmpeg_tools.detect_encoders(ffm),
                    "filters": ffmpeg_tools.has_filters(ffm, CAPABILITY_FILTERS),
                }
            return state["caps"]

    return {"ffmpeg.capabilities": capabilities}


def library_getter(
    data_dir: str | Path | None = None,
    library_dir: str | Path | None = None,
    probe: Callable[[Path], float] | None = None,
) -> Callable[[], Library]:
    """Lazy, locked, memoised Library factory."""
    state: dict[str, Library] = {}
    init_lock = threading.Lock()

    def lib() -> Library:
        with init_lock:
            if "lib" not in state:
                base = _data_base(data_dir)
                root = library_dir or os.environ.get("JUMUAH_LIBRARY_DIR") or base / "library"
                state["lib"] = Library(root, base / "projects.db", probe or make_probe(base))
            return state["lib"]

    return lib


def labels_registry(
    data_dir: str | Path | None = None,
    library_dir: str | Path | None = None,
    probe: Callable[[Path], float] | None = None,
    get_lib: Callable[[], Library] | None = None,
) -> dict[str, Callable[..., Any]]:
    """labels.* RPC methods. Labels live in <data dir>/labels/<friday>.json.

    labels.export takes its destination from main (dev builds only; main enforces that),
    which is why it is the second RPC besides projects.import that accepts a path."""
    svc = labels.LabelService(
        labels.LabelStore(_data_base(data_dir) / "labels"),
        get_lib or library_getter(data_dir, library_dir, probe))
    return {"labels.get": svc.get, "labels.save": svc.save, "labels.list": svc.list,
            "labels.export": svc.export}


def projects_registry(
    data_dir: str | Path | None = None,
    library_dir: str | Path | None = None,
    probe: Callable[[Path], float] | None = None,
    get_lib: Callable[[], Library] | None = None,
) -> dict[str, Callable[..., Any]]:
    """projects.* and artifacts.* RPC methods. The DB (projects.db) lives in `data_dir`
    / JUMUAH_DATA_DIR / cwd; the library root is `library_dir` / JUMUAH_LIBRARY_DIR /
    <data dir>/library. Opened lazily. `probe` is injectable; the default uses ffprobe when installed.
    `get_lib` lets other registries (labels) share the same Library."""
    lib = get_lib or library_getter(data_dir, library_dir, probe)

    def list_() -> list[dict[str, Any]]:
        return [p.to_dict() for p in lib().list()]

    def get(project_id: str) -> dict[str, Any]:
        return lib().get(project_id).to_dict()

    def import_(path: str, friday_date: str) -> dict[str, Any]:
        """The ONLY RPC that takes a path. The Electron main process has already
        validated it; the engine only reads it (the original is never modified)."""
        proj, dup = lib().import_source(Path(path), friday_date)
        return {"duplicate": dup, "project": proj.to_dict()}

    def resolve(project_id: str, artifact_id: str) -> dict[str, str]:
        # main only: used to serve jmedia:// URLs
        return {"path": str(lib().resolve(project_id, artifact_id))}

    return {"projects.list": list_, "projects.get": get, "projects.import": import_,
            "artifacts.resolve": resolve}


def _test_sleep_handler(_rec: Any, step: str, _progress: Callable[[float, str], None]) -> None:
    """Test-only job kind: a step named "sleep:<seconds>" sleeps, any other step is instant."""
    if step.startswith("sleep:"):
        time.sleep(float(step.split(":", 1)[1]))


def default_registry(
    notify: Callable[[str, dict[str, Any]], None] | None = None,
    handlers: dict[str, Handler] | None = None,
    data_dir: str | Path | None = None,
) -> dict[str, Callable[..., Any]]:
    if handlers is None:
        handlers = {}
        if os.environ.get("JUMUAH_TEST") == "1":
            handlers["_test.sleep"] = _test_sleep_handler
    reg: dict[str, Callable[..., Any]] = {"engine.ping": ping, "engine.selftest": selftest}
    reg.update(jobs_registry(notify or (lambda m, p: None), handlers, data_dir))
    shared_lib = library_getter(data_dir)
    reg.update(projects_registry(data_dir, get_lib=shared_lib))
    reg.update(labels_registry(data_dir, get_lib=shared_lib))
    reg.update(ffmpeg_registry(data_dir))
    reg.update(obs_registry(notify or (lambda m, p: None), data_dir))
    return reg


def obs_registry(
    notify: Callable[[str, dict[str, Any]], None],
    data_dir: str | Path | None = None,
    probe: Callable[[Path], float] | None = None,
    settle_s: float = 5.0,
) -> dict[str, Callable[..., Any]]:
    """obs.* RPC methods. The OBS password arrives only as secrets["obs_password"].

    obs.scan is the engine's only path input here: `folders` is the list of recording
    folders from main's settings and `folder_index` picks one. Main validates that list
    (Task 15b); the engine never accepts a free-form path for scanning. `known_keys`
    (content keys of existing projects) lets already-imported files be skipped.

    obs.connect sends the password to whatever `host`/`port` it is given, so main must
    validate them (Task 15b) before calling."""
    state: dict[str, Any] = {}
    lock = threading.Lock()
    base_probe = probe or make_probe(data_dir)

    def connect(host: str = "localhost", port: int = 4455,
                secrets: dict[str, str] | None = None) -> dict[str, Any]:
        password = secrets.get("obs_password") if isinstance(secrets, dict) else None
        # The lock is deliberately held across the network connect: it serializes
        # connect/disconnect so two racing obs.connect calls cannot leak a client.
        with lock:
            old = state.pop("client", None)
            if old is not None:
                old.disconnect()
            client = obs.ObsClient(host, port, notify=notify, probe=base_probe,
                                   settle_s=settle_s)
            client.connect(password)  # ValueError if empty; ObsError on failure
            state["client"] = client
        return {"ok": True}

    def disconnect() -> dict[str, Any]:
        with lock:
            client = state.pop("client", None)
        if client is not None:
            client.disconnect()
        return {"ok": True}

    def _client() -> obs.ObsClient | None:
        with lock:
            return state.get("client")

    def status() -> dict[str, bool]:
        c = _client()
        return c.status() if c else {"connected": False, "streaming": False,
                                     "recording": False}

    def check_settings() -> dict[str, Any]:
        c = _client()
        if c is None:
            raise obs.ObsError("not connected to OBS")
        return c.check_settings()

    def scan(folder_index: int, folders: list[str],
             known_keys: list[str] | None = None) -> list[str]:
        if (not isinstance(folder_index, int) or isinstance(folder_index, bool)
                or not isinstance(folders, list) or not 0 <= folder_index < len(folders)):
            raise ValueError("folder_index out of range")
        found = obs.scan_unprocessed(folders[folder_index], set(known_keys or ()), base_probe)
        return [str(p) for p in found]

    return {"obs.connect": connect, "obs.disconnect": disconnect, "obs.status": status,
            "obs.check_settings": check_settings, "obs.scan": scan}
