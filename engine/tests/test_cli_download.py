import hashlib
import io
import json
import threading
import zipfile
from http.server import BaseHTTPRequestHandler

import pytest
from test_downloads import QuietServer

from jumuah_engine.__main__ import main


def _zip(members):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        for name, data in members.items():
            z.writestr(name, data)
    return buf.getvalue()


class Files:
    def __init__(self, files):
        self.files = files
        outer = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_GET(self):
                body = outer.files.get(self.path.rsplit("/", 1)[-1])
                if body is None:
                    self.send_response(404)
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                self.send_response(200)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        self.httpd = QuietServer(("127.0.0.1", 0), H)
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def url(self, name):
        return f"http://127.0.0.1:{self.httpd.server_address[1]}/{name}"

    def stop(self):
        self.httpd.shutdown()
        self.httpd.server_close()


def _entry(srv, name, blob, **kw):
    e = {
        "name": name, "url": srv.url(name), "sha256": hashlib.sha256(blob).hexdigest(),
        "size": len(blob), "spdx": "MIT", "license_source": "x",
        "platforms": ["darwin-arm64"], "backend": "any", "kind": "ffmpeg", "archive": "zip",
    }
    e.update(kw)
    return e


@pytest.fixture
def srv(monkeypatch):
    monkeypatch.setenv("NO_PROXY", "127.0.0.1")
    monkeypatch.setenv("no_proxy", "127.0.0.1")
    blobs = {
        "ffm.zip": _zip({"ffmpeg": b"#!ffm"}),
        "ffp.zip": _zip({"ffprobe": b"#!ffp"}),
        "other.zip": _zip({"x": b"x"}),
    }
    s = Files(blobs)
    s.blobs = blobs
    yield s
    s.stop()


def _run(argv, capsys):
    code = main(argv)
    return code, json.loads(capsys.readouterr().out.strip().splitlines()[-1])


def _lock(tmp_path, entries):
    f = tmp_path / "lock.json"
    f.write_text(json.dumps(entries), encoding="utf-8")
    return f


def _args(lock, dest, os_="darwin-arm64", *extra):
    return ["download", "--lock", str(lock), "--os", os_, "--backend", "mlx", "--dest", str(dest), *extra]


def test_cli_download_installs_from_fake_lock(srv, tmp_path, capsys):
    lock = _lock(tmp_path, [
        _entry(srv, "ffm.zip", srv.blobs["ffm.zip"]),
        _entry(srv, "ffp.zip", srv.blobs["ffp.zip"]),
        _entry(srv, "other.zip", srv.blobs["other.zip"], platforms=["win32-x64"]),
    ])
    dest = tmp_path / "ff dest"
    code, out = _run(_args(lock, dest, "darwin-arm64", "--install-ffmpeg"), capsys)
    assert code == 0
    assert sorted(out["installed"]) == ["ffm.zip", "ffp.zip"]
    assert not (dest / "other.zip").exists()
    paths = json.loads((dest / "paths.json").read_text(encoding="utf-8"))
    assert set(paths) == {"ffmpeg", "ffprobe"}


def test_cli_download_without_install_flag_only_downloads(srv, tmp_path, capsys):
    lock = _lock(tmp_path, [_entry(srv, "ffm.zip", srv.blobs["ffm.zip"])])
    code, out = _run(_args(lock, tmp_path / "d"), capsys)
    assert code == 0 and out == {"installed": ["ffm.zip"]}
    assert not (tmp_path / "d" / "paths.json").exists()


def test_cli_incomplete_ffmpeg_is_error(srv, tmp_path, capsys):
    lock = _lock(tmp_path, [_entry(srv, "ffm.zip", srv.blobs["ffm.zip"])])
    code, out = _run(_args(lock, tmp_path / "d", "darwin-arm64", "--install-ffmpeg"), capsys)
    assert code != 0 and "ffprobe" in out["error"]


def test_cli_hash_mismatch_is_error(srv, tmp_path, capsys):
    lock = _lock(tmp_path, [_entry(srv, "ffm.zip", srv.blobs["ffm.zip"], sha256="0" * 64)])
    code, out = _run(_args(lock, tmp_path / "d"), capsys)
    assert code != 0 and "error" in out


def test_cli_no_matching_entries_is_error(srv, tmp_path, capsys):
    lock = _lock(tmp_path, [_entry(srv, "ffm.zip", srv.blobs["ffm.zip"])])
    code, out = _run(_args(lock, tmp_path / "d", "linux-x64"), capsys)
    assert code != 0 and "no downloads" in out["error"]


def test_cli_rejects_unknown_os(srv, tmp_path, capsys):
    lock = _lock(tmp_path, [_entry(srv, "ffm.zip", srv.blobs["ffm.zip"])])
    code, out = _run(_args(lock, tmp_path / "d", "unsupported"), capsys)
    assert code == 2 and "error" in out
