import errno
import hashlib
import os
import re
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from jumuah_engine import downloads
from jumuah_engine.downloads import DiskFull, HashMismatch, download, planned_bytes, select

BLOB = bytes((i * 7 + 3) % 251 for i in range(400_000))


class QuietServer(ThreadingHTTPServer):
    def handle_error(self, request, client_address):
        if isinstance(sys.exc_info()[1], ConnectionError):
            return
        super().handle_error(request, client_address)


class Server:
    """Local Range-capable server with switchable misbehaviours."""

    def __init__(self, blob=BLOB):
        self.blob = blob
        self.drop_at = None  # fraction of the body after which to cut the connection (once)
        self.ignore_range = False
        self.force_416 = False
        self.bad_content_range = False
        self.force_206 = False
        self.redirect_to = None
        self.sent = 0
        self.requests = []
        outer = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def _416(self):
                self.send_response(416)
                self.send_header("Content-Range", f"bytes */{len(outer.blob)}")
                self.send_header("Content-Length", "0")
                self.end_headers()

            def do_GET(self):
                rng = self.headers.get("Range")
                outer.requests.append(rng)
                if outer.redirect_to:
                    self.send_response(302)
                    self.send_header("Location", outer.redirect_to)
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                blob = outer.blob
                if outer.force_416:
                    return self._416()
                start = 0
                m = re.match(r"bytes=(\d+)-", rng or "")
                if outer.force_206 and not m:
                    m = re.match(r'bytes=(\d+)-', 'bytes=0-')
                if m and not outer.ignore_range:
                    start = int(m.group(1))
                    if start >= len(blob):
                        return self._416()
                    self.send_response(206)
                    first = start + 1 if outer.bad_content_range else start
                    self.send_header("Content-Range", f"bytes {first}-{len(blob) - 1}/{len(blob)}")
                else:
                    self.send_response(200)
                body = blob[start:]
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                if outer.drop_at is not None:
                    body = body[: int(len(body) * outer.drop_at)]
                    outer.drop_at = None
                for i in range(0, len(body), 16384):
                    chunk = body[i : i + 16384]
                    self.wfile.write(chunk)
                    outer.sent += len(chunk)
                self.wfile.flush()
                self.close_connection = True

        self.httpd = QuietServer(("127.0.0.1", 0), H)
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()

    def url(self, name="model.bin"):
        return f"http://127.0.0.1:{self.httpd.server_address[1]}/files/{name}"

    def stop(self):
        self.httpd.shutdown()
        self.httpd.server_close()


@pytest.fixture
def server(monkeypatch):
    monkeypatch.setenv("NO_PROXY", "127.0.0.1")
    monkeypatch.setenv("no_proxy", "127.0.0.1")
    s = Server()
    yield s
    s.stop()


def entry(server, blob=BLOB, **kw):
    e = {
        "name": "m", "url": server.url(), "sha256": hashlib.sha256(blob).hexdigest(),
        "size": len(blob), "spdx": "MIT", "license_source": "x",
        "platforms": ["win32-x64"], "backend": "any", "kind": "model", "archive": "none",
    }
    e.update(kw)
    return e


def test_download_verifies_hash(server, tmp_path):
    calls = []
    out = download(entry(server), tmp_path, lambda d, t: calls.append((d, t)))
    assert out == tmp_path / "model.bin"
    assert out.read_bytes() == BLOB
    assert not (tmp_path / "model.bin.part").exists()
    assert calls and calls[-1] == (len(BLOB), len(BLOB))


def test_resume_after_interrupt(server, tmp_path):
    server.drop_at = 0.5
    with pytest.raises(downloads.IncompleteDownload):
        download(entry(server), tmp_path)
    part = tmp_path / "model.bin.part"
    assert part.exists() and 0 < part.stat().st_size < len(BLOB)
    out = download(entry(server), tmp_path)
    assert out.read_bytes() == BLOB
    assert server.sent < 1.6 * len(BLOB)
    assert server.requests[1].startswith("bytes=")


def test_server_ignores_range_returns_200(server, tmp_path):
    (tmp_path / "model.bin.part").write_bytes(BLOB[:1000])
    server.ignore_range = True
    out = download(entry(server), tmp_path)
    assert out.read_bytes() == BLOB


def test_bad_content_range_restarts(server, tmp_path):
    (tmp_path / "model.bin.part").write_bytes(BLOB[:1000])
    server.bad_content_range = True
    # misaligned 206 -> truncate and restart from zero within the same call
    out = download(entry(server), tmp_path)
    assert out.read_bytes() == BLOB


def test_416_part_already_complete(server, tmp_path):
    (tmp_path / "model.bin.part").write_bytes(BLOB)
    out = download(entry(server), tmp_path)
    assert out.read_bytes() == BLOB
    assert not (tmp_path / "model.bin.part").exists()


def test_416_with_wrong_part_raises_mismatch(server, tmp_path):
    (tmp_path / "model.bin.part").write_bytes(b"x" * 10)
    server.force_416 = True
    with pytest.raises(HashMismatch):
        download(entry(server), tmp_path)
    assert not (tmp_path / "model.bin.part").exists()


def test_hash_mismatch_deletes_part(server, tmp_path):
    with pytest.raises(HashMismatch):
        download(entry(server, sha256="0" * 64), tmp_path)
    assert not (tmp_path / "model.bin.part").exists()
    assert not (tmp_path / "model.bin").exists()


def test_disk_full_raises_and_keeps_part(server, tmp_path, monkeypatch):
    real_open = open

    class Full:
        def __init__(self, f):
            self.f, self.n = f, 0

        def write(self, b):
            if self.n > 20_000:
                raise OSError(errno.ENOSPC, "No space left on device")
            self.n += len(b)
            return self.f.write(b)

        def __enter__(self):
            return self

        def __exit__(self, *a):
            self.f.close()

    monkeypatch.setattr(downloads, "_open_part", lambda p, mode: Full(real_open(p, mode)))
    with pytest.raises(DiskFull):
        download(entry(server), tmp_path)
    assert (tmp_path / "model.bin.part").stat().st_size > 0


def test_disk_full_winerror_112(server, tmp_path, monkeypatch):
    def boom(p, mode):
        e = OSError(0, "disk full")
        e.winerror = 112
        raise e

    monkeypatch.setattr(downloads, "_open_part", boom)
    with pytest.raises(DiskFull):
        download(entry(server), tmp_path)


def test_select_filters_by_os_and_backend():
    def e(n, plat, be):
        return {"name": n, "platforms": plat, "backend": be, "size": 10}

    es = [
        e("a", ["win32-x64"], "any"), e("b", ["win32-x64"], "cuda12"),
        e("c", ["darwin-arm64"], "mlx"), e("d", ["win32-x64", "linux-x64"], "cpu"),
    ]
    assert [x["name"] for x in select(es, "win32-x64", "cuda12")] == ["a", "b"]
    assert [x["name"] for x in select(es, "win32-x64", "cpu")] == ["a", "d"]
    assert [x["name"] for x in select(es, "darwin-arm64", "mlx")] == ["c"]
    assert planned_bytes(es) == 40


def test_dest_with_spaces(server, tmp_path):
    dest = tmp_path / "SCO LAPTOP" / "Jumuah Editor ü"
    out = download(entry(server), dest)
    assert out.parent == dest and out.read_bytes() == BLOB


@pytest.mark.parametrize("bad", ["..%2F..%2Fevil", "..%5Cevil", "%2e%2e", "C%3Ax", "a%00b"])
def test_traversal_filenames_rejected(server, tmp_path, bad):
    dest = tmp_path / "dest"
    with pytest.raises(downloads.DownloadError):
        download(entry(server, url=server.url(bad)), dest)
    assert [p for p in tmp_path.rglob("*") if p != dest] == []


def test_misaligned_206_on_full_request_raises(server, tmp_path):
    (tmp_path / "model.bin.part").write_bytes(BLOB[:1000])
    server.bad_content_range = True
    server.force_206 = True  # even a request without Range gets a misaligned 206
    with pytest.raises(downloads.DownloadError, match="misaligned"):
        download(entry(server), tmp_path)


def test_non_http_scheme_rejected(tmp_path):
    with pytest.raises(downloads.DownloadError):
        download({"url": "file:///etc/passwd", "sha256": "0" * 64, "size": 1}, tmp_path)
    with pytest.raises(downloads.DownloadError):
        download({"url": "ftp://x/y.bin", "sha256": "0" * 64, "size": 1}, tmp_path)


def test_redirect_to_file_scheme_rejected(server, tmp_path):
    server.redirect_to = "file:///x"
    with pytest.raises(downloads.DownloadError):
        download(entry(server), tmp_path)


@pytest.mark.parametrize(
    "bad", ["CON", "con.txt", "NUL.bin", "com1", "LPT9.x", "name.", "name%20"]
)
def test_reserved_and_trailing_names_rejected(server, tmp_path, bad):
    with pytest.raises(downloads.DownloadError):
        download(entry(server, url=server.url(bad)), tmp_path / "d")


def test_tls_context_uses_os_trust_store():
    import ssl

    import truststore

    ctx = downloads.tls_context()
    assert isinstance(ctx, truststore.SSLContext)
    assert ctx.verify_mode == ssl.CERT_REQUIRED
    assert ctx.check_hostname is True


def test_open_url_uses_tls_context(monkeypatch):
    seen = []

    class Spy(downloads.urllib.request.HTTPSHandler):
        def __init__(self, context=None, **kw):
            seen.append(context)
            super().__init__(context=context, **kw)

    monkeypatch.setattr(downloads.urllib.request, "HTTPSHandler", Spy)
    with pytest.raises(OSError):
        downloads._open_url("https://127.0.0.1:1/x", 0)
    assert seen and type(seen[0]).__module__.startswith("truststore")


@pytest.mark.skipif(os.environ.get("JUMUAH_LIVE_NET") != "1", reason="live network opt-in")
def test_live_github_tls():
    resp = downloads._open_url("https://github.com", 0)
    with resp:
        assert resp.status == 200
