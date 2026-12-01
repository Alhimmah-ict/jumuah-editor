import io
import json
import os
import subprocess
import sys
import threading
from pathlib import Path

from jumuah_engine.rpc import Server

SRC = str(Path(__file__).resolve().parents[1] / "src")


def run(registry, lines):
    stdin = io.StringIO("".join(line + "\n" for line in lines))
    stdout = io.StringIO()
    Server(registry, stdin, stdout).serve()
    return [json.loads(x) for x in stdout.getvalue().splitlines()], stdout.getvalue()


def req(method, params=None, id_=1):
    d = {"jsonrpc": "2.0", "id": id_, "method": method}
    if params is not None:
        d["params"] = params
    return json.dumps(d)


def test_ping_roundtrip():
    from jumuah_engine.methods import default_registry

    out, _ = run(default_registry(), [req("engine.ping")])
    assert out[0]["id"] == 1
    assert out[0]["result"]["ok"] is True
    assert out[0]["result"]["version"]


def test_unknown_method():
    out, _ = run({}, [req("nope")])
    assert out[0]["error"]["code"] == -32601


def test_invalid_json():
    out, _ = run({"a": lambda: 1}, ["{not json", req("a", id_=2)])
    assert out[0]["error"]["code"] == -32700
    assert out[0]["id"] is None
    assert out[1]["result"] == 1


def test_exception_in_handler():
    def boom():
        raise ValueError("bad")

    out, raw = run({"boom": boom}, [req("boom")])
    err = out[0]["error"]
    assert err["code"] == -32000
    assert err["data"]["type"] == "ValueError"
    assert "Traceback" not in raw


def test_notification_shape():
    stdout = io.StringIO()
    s = Server({}, io.StringIO(""), stdout)
    s.notify("job.progress", {"job_id": "j", "step": "s", "progress": 0.5, "message": "m"})
    msg = json.loads(stdout.getvalue())
    assert "id" not in msg
    assert msg["jsonrpc"] == "2.0"
    assert msg["method"] == "job.progress"
    assert msg["params"]["progress"] == 0.5


def test_secrets_passed_and_never_logged(capsys):
    seen = {}

    def h(x, secrets):
        seen["s"] = secrets
        return x

    out, _ = run(
        {"h": h}, [req("h", {"x": 3, "_secrets": {"obs_password": "x1"}})]
    )
    assert seen["s"] == {"obs_password": "x1"}
    assert out[0]["result"] == 3
    assert "x1" not in capsys.readouterr().err


def test_concurrent_notify_lines_not_interleaved():
    stdout = io.StringIO()
    s = Server({}, io.StringIO(""), stdout)

    def work():
        for i in range(100):
            s.notify("job.progress", {"job_id": "j", "step": "s", "progress": 0.1,
                                      "message": "é" * 50 + str(i)})

    ts = [threading.Thread(target=work) for _ in range(10)]
    for t in ts:
        t.start()
    for t in ts:
        t.join()
    lines = stdout.getvalue().split("\n")
    assert lines[-1] == ""
    lines = lines[:-1]
    assert len(lines) == 1000
    for line in lines:
        json.loads(line)


def test_selftest_cli(tmp_path):
    cwd = tmp_path / "dir é with space"
    cwd.mkdir()
    env = {k: v for k, v in os.environ.items() if k not in ("PYTHONUTF8", "PYTHONIOENCODING")}
    env["PYTHONPATH"] = os.pathsep.join([SRC, env.get("PYTHONPATH", "")])
    p = subprocess.run(
        [sys.executable, "-m", "jumuah_engine", "--selftest"],
        check=False, cwd=cwd, env=env, capture_output=True, timeout=60,
    )
    assert p.returncode == 0, p.stderr.decode("utf-8", "replace")
    data = json.loads(p.stdout.decode("utf-8"))
    assert data["ok"] is True


def test_typeerror_in_handler_body_is_server_error():
    def h():
        raise TypeError("inside")

    out, _ = run({"h": h}, [req("h")])
    assert out[0]["error"]["code"] == -32000
    assert out[0]["error"]["data"]["type"] == "TypeError"


def test_missing_and_extra_params_are_invalid_params():
    def h(a):
        return a

    out, _ = run({"h": h}, [req("h", {}), req("h", {"a": 1, "b": 2}, id_=2)])
    assert out[0]["error"]["code"] == -32602
    assert out[1]["error"]["code"] == -32602


def test_scalar_params_invalid():
    out, _ = run({"h": lambda: 1}, [req("h", 5)])
    assert out[0]["error"]["code"] == -32602


def test_secret_scrubbed_from_error_message():
    def h(secrets):
        raise ValueError(f"bad {secrets['obs_password']}")

    out, raw = run({"h": h}, [req("h", {"_secrets": {"obs_password": "hunter2"}})])
    assert "hunter2" not in raw
    assert out[0]["error"]["message"] == "bad ***"
    assert out[0]["error"]["data"]["type"] == "ValueError"


def test_unserializable_result_returns_error_and_keeps_serving():
    registry = {"bad": lambda: {"x": object()}, "ok": lambda: 1}
    out, _ = run(registry, [req("bad", id_=1), req("ok", id_=2)])
    assert out[0]["id"] == 1
    assert out[0]["error"]["code"] == -32000
    assert out[0]["error"]["data"]["type"] == "TypeError"
    assert out[1]["result"] == 1
