"""OBS Studio integration over obs-websocket v5 (via the in-house obsws5 client).

- ObsClient reports connection / stream / record status, probes OBS settings, and when a
  recording stops validates the file and emits the `obs.recording_ready` notification.
  It never creates projects; the Electron main process does that (Task 15b).
- The OBS password is never logged and never put in an exception message (obsws5 never
  logs it, never puts it in an exception message or repr()).
"""

from __future__ import annotations

import threading
import time
from collections.abc import Callable
from datetime import datetime
from pathlib import Path
from typing import Any

from .obsws5 import ObsWs
from .projects import content_key

STOPPED = "OBS_WEBSOCKET_OUTPUT_STOPPED"
OUTPUTS_SUB = 1 << 6  # obs-websocket EventSubscription.Outputs
VIDEO_EXTS = frozenset({".mkv", ".mp4", ".mov", ".flv", ".ts", ".m4v"})
# Where OBS keeps "Automatically record when streaming" (basic.ini). Tried in order; the
# first one OBS returns a value for wins. None of them being readable is a spike finding.
AUTO_RECORD_PARAMS = (("Advanced", "RecordWhenStreaming"),
                      ("AdvOut", "RecordWhenStreaming"),
                      ("SimpleOutput", "RecordWhenStreaming"))

Probe = Callable[[Path], float]
Notify = Callable[[str, dict[str, Any]], None]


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
        self._ws: ObsWs | None = None
        self._lock = threading.Lock()
        self._gen = 0  # bumped by disconnect(); announcements from an older connection are dropped

    # -- connection -------------------------------------------------------------
    def connect(self, password: str | None) -> None:
        if not password:
            raise ValueError("OBS password must not be empty")
        self.disconnect()
        try:
            ws = ObsWs(self.host, self.port, password, event_subscriptions=OUTPUTS_SUB,
                       on_event=self._on_event, timeout=self._timeout)
        except Exception as e:  # noqa: BLE001 - never chain: messages may echo settings
            raise ObsError(f"could not connect to OBS ({type(e).__name__})") from None
        with self._lock:
            self._ws = ws

    def disconnect(self) -> None:
        self._gen += 1
        with self._lock:
            ws, self._ws = self._ws, None
        if ws is not None:
            try:
                ws.close()
            except Exception:  # noqa: BLE001, S110
                pass

    # -- requests ---------------------------------------------------------------
    def _call(self, name: str, data: dict[str, Any] | None = None) -> dict[str, Any]:
        ws = self._ws
        if ws is None:
            raise ObsError("not connected to OBS")
        try:
            return ws.request(name, data)
        except Exception as e:  # noqa: BLE001
            raise ObsError(f"OBS request {name} failed ({type(e).__name__})") from None

    def status(self) -> dict[str, bool]:
        off = {"connected": False, "streaming": False, "recording": False}
        if self._ws is None:
            return off
        try:
            stream = self._call("GetStreamStatus")
            record = self._call("GetRecordStatus")
        except ObsError:
            return off
        return {"connected": True, "streaming": bool(stream.get("outputActive")),
                "recording": bool(record.get("outputActive"))}

    def check_settings(self) -> dict[str, Any]:
        """Auto-record-when-streaming and record folder; None = not readable via v5
        (a spike finding, not an error)."""
        auto: bool | None = None
        for cat, name in AUTO_RECORD_PARAMS:
            try:
                val = self._call("GetProfileParameter", {
                    "parameterCategory": cat, "parameterName": name}).get("parameterValue")
            except ObsError:
                continue
            if isinstance(val, str) and val.strip().lower() in ("true", "1", "false", "0"):
                auto = val.strip().lower() in ("true", "1")
                break
        folder: str | None = None
        try:
            folder = self._call("GetRecordDirectory").get("recordDirectory") or None
        except ObsError:
            pass
        return {"auto_record_when_streaming": auto, "record_folder": folder}

    # -- events -----------------------------------------------------------------
    def _on_event(self, kind: str, data: dict[str, Any]) -> None:
        if kind == "RecordStateChanged":
            self.on_record_state_changed(data)

    def on_record_state_changed(self, data: dict[str, Any]) -> None:
        """RecordStateChanged event data (runs on the reader thread, so validation, which
        sleeps, is handed to a worker thread)."""
        if data.get("outputState") != STOPPED:
            return
        path = data.get("outputPath")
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
