import threading
import time

import pytest
from fake_obs_server import FakeObs

from jumuah_engine.obsws5 import ObsWs, ObsWsError

PW = "hunter2-secret"
OUTPUTS = 1 << 6


def connect(fake, password=PW, on_event=None, timeout=3.0):
    return ObsWs("127.0.0.1", fake.port, password, event_subscriptions=OUTPUTS,
                 on_event=on_event, timeout=timeout)


@pytest.fixture
def fake():
    with FakeObs(PW) as f:
        yield f


def test_handshake_and_request_round_trip(fake):
    fake.streaming = True
    ws = connect(fake)
    try:
        assert ws.request("GetStreamStatus")["outputActive"] is True
        fake.record_directory = "D:/x y"
        assert ws.request("GetRecordDirectory") == {"recordDirectory": "D:/x y"}
    finally:
        ws.close()


def test_request_data_is_sent(fake):
    fake.profile_params[("A", "B")] = "true"
    ws = connect(fake)
    try:
        r = ws.request("GetProfileParameter", {"parameterCategory": "A", "parameterName": "B"})
        assert r["parameterValue"] == "true"
    finally:
        ws.close()


def test_wrong_password_raises_without_leaking(fake):
    with pytest.raises(ObsWsError) as ei:
        connect(fake, "wrong-password-xyz")
    assert "wrong-password-xyz" not in str(ei.value)
    assert "wrong-password-xyz" not in repr(ei.value)


def test_no_auth_server_works(fake):
    fake.require_auth = False
    ws = connect(fake, "anything")
    try:
        assert ws.request("GetVersion")["rpcVersion"] == 1
    finally:
        ws.close()


def test_failed_request_raises_with_code(fake):
    ws = connect(fake)
    try:
        with pytest.raises(ObsWsError) as ei:
            ws.request("Bogus")
        assert "Bogus" in str(ei.value) and "204" in str(ei.value)
    finally:
        ws.close()


def test_events_delivered_and_raising_callback_survives(fake):
    got: list = []
    calls = []

    def cb(kind, data):
        calls.append(kind)
        if len(calls) == 1:
            raise RuntimeError("boom")
        got.append((kind, data))

    ws = connect(fake, on_event=cb)
    try:
        fake.emit_record_state("OBS_WEBSOCKET_OUTPUT_STARTED", None)
        fake.emit_record_state("OBS_WEBSOCKET_OUTPUT_STOPPED", "C:/a b.mkv")
        deadline = time.time() + 3
        while not got and time.time() < deadline:
            time.sleep(0.02)
        kind, data = got[0]
        assert kind == "RecordStateChanged"
        assert data["outputState"] == "OBS_WEBSOCKET_OUTPUT_STOPPED"
        assert data["outputPath"] == "C:/a b.mkv"
        assert ws.request("GetVersion")  # reader still alive
    finally:
        ws.close()


def test_server_close_fails_pending_request_quickly():
    with FakeObs(PW) as f:
        f.hang_on = "GetStreamStatus"
        ws = connect(f, timeout=10.0)
        threading.Timer(0.3, f.drop_connections).start()
        t0 = time.time()
        with pytest.raises(ObsWsError):
            ws.request("GetStreamStatus")
        assert time.time() - t0 < 5
        with pytest.raises(ObsWsError):
            ws.request("GetVersion")
        ws.close()


def test_close_twice(fake):
    ws = connect(fake)
    ws.close()
    ws.close()
    with pytest.raises(ObsWsError):
        ws.request("GetVersion")


def test_repr_hides_password(fake):
    ws = connect(fake)
    try:
        assert PW not in repr(ws)
    finally:
        ws.close()
