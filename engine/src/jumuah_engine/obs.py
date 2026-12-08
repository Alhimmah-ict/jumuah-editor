"""OBS Studio integration over obs-websocket v5 (via obsws-python).

- ObsClient reports connection / stream / record status, probes OBS settings, and when a
  recording stops validates the file and emits the `obs.recording_ready` notification.
  It never creates projects; the Electron main process does that (Task 15b).
- The OBS password is never logged and never put in an exception message. obsws-python
  itself logs the password at INFO and in repr(), so its loggers are silenced here.
"""

from __future__ import annotations

import logging
import threading
import time
from collections.abc import Callable
from datetime import datetime
from pathlib import Path
from typing import Any

import obsws_python as obsws
from obsws_python.subs import Subs

from .projects import content_key

STOPPED = "OBS_WEBSOCKET_OUTPUT_STOPPED"
VIDEO_EXTS = frozenset({".mkv", ".mp4", ".mov", ".flv", ".ts", ".m4v"})
# Where OBS keeps "Automatically record when streaming" (basic.ini). Tried in order; the
# first one OBS returns a value for wins. None of them being readable is a spike finding.
AUTO_RECORD_PARAMS = (("Advanced", "RecordWhenStreaming"),
                      ("AdvOut", "RecordWhenStreaming"),
                      ("SimpleOutput", "RecordWhenStreaming"))

Probe = Callable[[Path], float]
Notify = Callable[[str, dict[str, Any]], None]

# obsws-python logs "password='...'" at INFO. Make sure that can never be emitted.
logging.getLogger("obsws_python").setLevel(logging.CRITICAL)


class ObsError(Exception):
    """Connection/request failure. Messages never contain the password."""


def validate_recording(path: str | Path, ffprobe: Probe, delay_s: float = 5.0,
                       sleep: Callable[[float], None] = time.sleep) -> float | None:
    """The duration (> 0) when the file has one and two probes `delay_s` apart agree on
    both size and duration (i.e. OBS has finished writing it); else None. `ffprobe` is a
    Path -> duration-seconds callable."""
    p = Path(path)
    try:
        size1, dur1 = p.stat().st_size, ffprobe(p)
        if not dur1 > 0:
            return None
        sleep(delay_s)
        size2, dur2 = p.stat().st_size, ffprobe(p)
    except Exception:  # noqa: BLE001 - unreadable/partial file is simply not valid yet
        return None
    return dur1 if size1 == size2 and dur1 == dur2 else None


def recording_start_local(path: str | Path, duration_s: float) -> str:
    """When the recording STARTED, as local time "YYYY-MM-DDTHH:MM:SS" (the plan's
    `recorded_at_local`). Local, not UTC: the Friday date is the date on the wall clock.

    Takes the earliest of the file's creation time (st_birthtime: Windows with Python 3.12+
    and macOS; absent on Linux) and mtime minus the probed duration (mtime is when OBS
    stopped writing). Using the start, not the end, keeps a recording that crosses midnight
    on the day it began."""
    st = Path(path).stat()
    candidates = [st.st_mtime - max(duration_s, 0.0)]
    birth = getattr(st, "st_birthtime", None)
    if birth:
        candidates.append(birth)
    return datetime.fromtimestamp(min(candidates)).strftime("%Y-%m-%dT%H:%M:%S")


def scan_unprocessed(folder: str | Path, known_keys: set[str], probe: Probe) -> list[Path]:
    """Video files in `folder` (non-recursive) whose content_key is not in `known_keys`.
    Files that cannot be probed (still being written, corrupt) are skipped."""
    d = Path(folder)
    if not d.is_dir():
        return []
    out: list[Path] = []
    for f in sorted(d.iterdir()):
        if not f.is_file() or f.suffix.lower() not in VIDEO_EXTS:
            continue
        try:
            key = content_key(f, probe(f))
        except Exception:  # noqa: BLE001, S112
            continue
        if key not in known_keys:
            out.append(f)
    return out


class ObsClient:
    def __init__(self, host: str = "localhost", port: int = 4455, *,
                 notify: Notify | None = None, probe: Probe | None = None,
                 settle_s: float = 5.0, timeout: float = 5.0):
        self.host, self.port = host, port
        self._notify = notify or (lambda m, p: None)
        self._probe = probe
        self._settle_s = settle_s
        self._timeout = timeout
        self._req: Any = None
        self._ev: Any = None
        self._lock = threading.Lock()
        self._gen = 0  # bumped by disconnect(); announcements from an older connection are dropped

    # -- connection -------------------------------------------------------------
    def connect(self, password: str | None) -> None:
        if not password:
            raise ValueError("OBS password must not be empty")
        self.disconnect()
        req = ev = None
        try:
            req = obsws.ReqClient(host=self.host, port=self.port, password=password,
                                  timeout=self._timeout)
            ev = obsws.EventClient(host=self.host, port=self.port, password=password,
                                   subs=int(Subs.OUTPUTS), timeout=self._timeout)
            ev.callback.register(self.on_record_state_changed)
        except Exception as e:  # noqa: BLE001 - never chain: messages may echo settings
            for c in (req, ev):
                self._close(c)
            raise ObsError(f"could not connect to OBS ({type(e).__name__})") from None
        with self._lock:
            self._req, self._ev = req, ev

    @staticmethod
    def _close(client: Any) -> None:
        if client is not None:
            try:
                client.disconnect()
            except Exception:  # noqa: BLE001, S110
                pass

    def disconnect(self) -> None:
        self._gen += 1
        with self._lock:
            req, ev, self._req, self._ev = self._req, self._ev, None, None
        self._close(req)
        self._close(ev)

    # -- requests ---------------------------------------------------------------
    def _call(self, name: str, *args: Any) -> Any:
        req = self._req
        if req is None:
            raise ObsError("not connected to OBS")
        try:
            return getattr(req, name)(*args)
        except Exception as e:  # noqa: BLE001
            raise ObsError(f"OBS request {name} failed ({type(e).__name__})") from None

    def status(self) -> dict[str, bool]:
        off = {"connected": False, "streaming": False, "recording": False}
        if self._req is None:
            return off
        try:
            stream = self._call("get_stream_status")
            record = self._call("get_record_status")
        except ObsError:
            return off
        return {"connected": True, "streaming": bool(stream.output_active),
                "recording": bool(record.output_active)}

    def check_settings(self) -> dict[str, Any]:
        """Auto-record-when-streaming and record folder; None = not readable via v5
        (a spike finding, not an error)."""
        auto: bool | None = None
        for cat, name in AUTO_RECORD_PARAMS:
            try:
                val = self._call("get_profile_parameter", cat, name).parameter_value
            except ObsError:
                continue
            if isinstance(val, str) and val.strip().lower() in ("true", "1", "false", "0"):
                auto = val.strip().lower() in ("true", "1")
                break
        folder: str | None = None
        try:
            folder = self._call("get_record_directory").record_directory or None
        except ObsError:
            pass
        return {"auto_record_when_streaming": auto, "record_folder": folder}

    # -- events -----------------------------------------------------------------
    def on_record_state_changed(self, data: Any) -> None:
        """obsws-python event callback (runs on its event thread, so validation, which
        sleeps, is handed to a worker thread)."""
        if getattr(data, "output_state", None) != STOPPED:
            return
        path = getattr(data, "output_path", None)
        if path:
            threading.Thread(target=self._announce, args=(path, self._gen), daemon=True).start()

    def _announce(self, path: str, gen: int) -> None:
        try:
            probe = self._probe
            if probe is None:
                raise RuntimeError("ffprobe not configured")
            dur = validate_recording(path, probe, self._settle_s)
            if dur is not None:
                if gen == self._gen:
                    self._notify("obs.recording_ready", {
                        "path": path, "duration_s": dur,
                        "recorded_at_local": recording_start_local(path, dur)})
                return
        except Exception:  # noqa: BLE001, S110
            pass
        if gen == self._gen:
            self._notify("obs.recording_invalid", {"path": path})
