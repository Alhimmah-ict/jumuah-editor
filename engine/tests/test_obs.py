import io
import json
import logging
import queue
import sys
from pathlib import Path

import pytest
from fake_obs_server import FakeObs

from jumuah_engine import obs
from jumuah_engine.methods import obs_registry
from jumuah_engine.projects import content_key
from jumuah_engine.rpc import Server

PW = "hunter2-secret"


@pytest.fixture
def fake():
    with FakeObs(PW) as f:
        yield f


def make_client(fake, notify=None, probe=lambda p: 10.0):
    return obs.ObsClient(port=fake.port, host="127.0.0.1", notify=notify or (lambda m, p: None),
                         probe=probe, settle_s=0)


def test_empty_password_refused(fake):
    c = make_client(fake)
    for bad in ("", None):
        with pytest.raises(ValueError):
            c.connect(bad)
    assert fake.requests == []


def test_wrong_password_fails_cleanly(fake):
    c = make_client(fake)
    with pytest.raises(obs.ObsError) as ei:
        c.connect("not-the-password")
    assert "not-the-password" not in str(ei.value)
    assert c.status() == {"connected": False, "streaming": False, "recording": False}


def test_status_reflects_stream_and_record(fake):
    c = make_client(fake)
    c.connect(PW)
    try:
        assert c.status() == {"connected": True, "streaming": False, "recording": False}
        fake.streaming = True
        fake.recording = True
        assert c.status() == {"connected": True, "streaming": True, "recording": True}
    finally:
        c.disconnect()


def test_status_unconnected():
    c = obs.ObsClient()
    assert c.status() == {"connected": False, "streaming": False, "recording": False}


def test_check_settings_unreadable_is_none_not_error(fake):
    c = make_client(fake)
    c.connect(PW)
    try:
        r = c.check_settings()
        assert r == {"auto_record_when_streaming": None, "record_folder": "C:/Rec"}
        fake.profile_params[("Advanced", "RecordWhenStreaming")] = "true"
        assert c.check_settings()["auto_record_when_streaming"] is True
        fake.profile_params[("Advanced", "RecordWhenStreaming")] = "false"
        assert c.check_settings()["auto_record_when_streaming"] is False
    finally:
        c.disconnect()


def test_record_stopped_emits_recording_ready_with_spaced_path(fake, tmp_path):
    rec = tmp_path / "Jumuah Opname é" / "2026-12-04 12-00-00.mkv"
    rec.parent.mkdir()
    rec.write_bytes(b"x" * 100)
    q: queue.Queue = queue.Queue()
    c = make_client(fake, notify=lambda m, p: q.put((m, p)))
    c.connect(PW)
    try:
        fake.emit_record_state("OBS_WEBSOCKET_OUTPUT_STARTED", None)
        fake.emit_record_state("OBS_WEBSOCKET_OUTPUT_STOPPED", str(rec))
        method, params = q.get(timeout=5)
        assert method == "obs.recording_ready"
        assert params["path"] == str(rec)
        assert params["duration_s"] == 10.0
        assert q.empty()
    finally:
        c.disconnect()


def test_recording_ready_has_local_start_time(fake, tmp_path):
    import os
    from datetime import datetime
    rec = tmp_path / "a.mkv"
    rec.write_bytes(b"x" * 100)
    # finished 00:05 local on the 5th after a 20 min recording: it started on the 4th
    end = datetime(2001, 12, 5, 0, 5, 0).timestamp()
    os.utime(rec, (end, end))
    q: queue.Queue = queue.Queue()
    c = make_client(fake, notify=lambda m, p: q.put((m, p)), probe=lambda p: 1200.0)
    c.connect(PW)
    try:
        fake.emit_record_state("OBS_WEBSOCKET_OUTPUT_STOPPED", str(rec))
        method, params = q.get(timeout=5)
        assert method == "obs.recording_ready"
        got = params["recorded_at_local"]
        assert got == "2001-12-04T23:45:00"
        assert len(got) == 19 and got[10] == "T"
    finally:
        c.disconnect()


def test_recording_start_local_uses_earliest_of_birth_and_mtime_minus_duration(tmp_path):
    import os
    from datetime import datetime
    rec = tmp_path / "b.mkv"
    rec.write_bytes(b"x")
    end = datetime(2001, 12, 5, 0, 5, 0).timestamp()
    os.utime(rec, (end, end))
    start = obs.recording_start_local(rec, 600.0)
    assert start == "2001-12-04T23:55:00"  # creation time (now) is later than the mtime-based start


def test_invalid_recording_not_announced_as_ready(fake, tmp_path):
    rec = tmp_path / "a b.mkv"
    rec.write_bytes(b"x")
    q: queue.Queue = queue.Queue()
    c = make_client(fake, notify=lambda m, p: q.put((m, p)), probe=lambda p: 0.0)
    c.connect(PW)
    try:
        fake.emit_record_state("OBS_WEBSOCKET_OUTPUT_STOPPED", str(rec))
        method, _ = q.get(timeout=5)
        assert method == "obs.recording_invalid"
    finally:
        c.disconnect()


def test_validate_accepts_stable_file(tmp_path):
    f = tmp_path / "a.mkv"
    f.write_bytes(b"x" * 10)
    assert obs.validate_recording(f, lambda p: 5.0, delay_s=0)


def test_validate_rejects_zero_duration_and_probe_errors(tmp_path):
    f = tmp_path / "a.mkv"
    f.write_bytes(b"x" * 10)
    assert not obs.validate_recording(f, lambda p: 0.0, delay_s=0)

    def boom(p):
        raise RuntimeError("ffprobe failed")
    assert not obs.validate_recording(f, boom, delay_s=0)
    assert not obs.validate_recording(tmp_path / "missing.mkv", lambda p: 5.0, delay_s=0)


def test_validate_rejects_growing_file(tmp_path):
    f = tmp_path / "a.mkv"
    f.write_bytes(b"x" * 10)

    def grow(_s):
        with open(f, "ab") as h:
            h.write(b"y" * 10)
    assert not obs.validate_recording(f, lambda p: 5.0, delay_s=1, sleep=grow)


def test_validate_rejects_changing_duration(tmp_path):
    f = tmp_path / "a.mkv"
    f.write_bytes(b"x" * 10)
    durs = iter([5.0, 6.0])
    assert not obs.validate_recording(f, lambda p: next(durs), delay_s=0)


def test_scan_skips_known(tmp_path):
    a, b = tmp_path / "a b.mkv", tmp_path / "b.mp4"
    a.write_bytes(b"aaa")
    b.write_bytes(b"bbb")
    (tmp_path / "notes.txt").write_text("x")
    known = {content_key(a, 7.0)}
    got = obs.scan_unprocessed(tmp_path, known, lambda p: 7.0)
    assert got == [b]
    assert obs.scan_unprocessed(tmp_path, set(), lambda p: 7.0) == [a, b]
    assert obs.scan_unprocessed(tmp_path / "nope", set(), lambda p: 7.0) == []


def test_password_not_logged(fake, capsys):
    root = logging.getLogger()
    handler = logging.StreamHandler(sys.stderr)
    old = root.level
    root.addHandler(handler)
    root.setLevel(logging.DEBUG)
    try:
        c = make_client(fake)
        c.connect(PW)
        c.status()
        c.disconnect()
        bad = make_client(fake)
        with pytest.raises(obs.ObsError):
            bad.connect(PW + "x")
    finally:
        root.removeHandler(handler)
        root.setLevel(old)
    out = capsys.readouterr()
    assert PW not in out.err and PW not in out.out


def test_rpc_connect_status_scan_end_to_end(fake, tmp_path):
    rec = tmp_path / "rec dir"
    rec.mkdir()
    (rec / "x y.mkv").write_bytes(b"z")
    notes: list = []
    reg = obs_registry(lambda m, p: notes.append((m, p)), probe=lambda p: 3.0, settle_s=0)
    req = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "obs.connect",
                      "params": {"host": "127.0.0.1", "port": fake.port,
                                 "_secrets": {"obs_password": PW}}}) + "\n"
    req += json.dumps({"jsonrpc": "2.0", "id": 2, "method": "obs.status"}) + "\n"
    req += json.dumps({"jsonrpc": "2.0", "id": 3, "method": "obs.scan",
                       "params": {"folder_index": 0, "folders": [str(rec)]}}) + "\n"
    req += json.dumps({"jsonrpc": "2.0", "id": 4, "method": "obs.scan",
                       "params": {"folder_index": 5, "folders": [str(rec)]}}) + "\n"
    req += json.dumps({"jsonrpc": "2.0", "id": 5, "method": "obs.connect",
                       "params": {"_secrets": {"obs_password": ""}}}) + "\n"
    out = io.StringIO()
    Server(reg, io.StringIO(req), out).serve()
    r = {m["id"]: m for m in map(json.loads, out.getvalue().splitlines())}
    assert r[1]["result"] == {"ok": True}
    assert r[2]["result"]["connected"] is True
    assert r[3]["result"] == [str(rec / "x y.mkv")]
    assert "error" in r[4] and "error" in r[5]
    assert PW not in out.getvalue()
    reg["obs.disconnect"]()


def test_scan_known_keys_param(tmp_path):
    f = tmp_path / "a.mkv"
    f.write_bytes(b"abc")
    reg = obs_registry(lambda m, p: None, probe=lambda p: 2.0, settle_s=0)
    k = content_key(f, 2.0)
    assert reg["obs.scan"](folder_index=0, folders=[str(tmp_path)], known_keys=[k]) == []
    assert Path(reg["obs.scan"](folder_index=0, folders=[str(tmp_path)])[0]) == f


def test_recording_start_local_prefers_earlier_birthtime(tmp_path):
    """A copied/touched file whose mtime is far in the future: when the platform reports a
    creation time (Windows, macOS) it is earlier than mtime - duration and wins."""
    import os
    from datetime import datetime
    rec = tmp_path / "c.mkv"
    rec.write_bytes(b"x")
    future = datetime(2099, 1, 1, 12, 0, 0).timestamp()
    os.utime(rec, (future, future))
    start = obs.recording_start_local(rec, 60.0)
    if hasattr(rec.stat(), "st_birthtime"):
        assert start < "2099-01-01T00:00:00"
    else:
        assert start == "2099-01-01T11:59:00"
