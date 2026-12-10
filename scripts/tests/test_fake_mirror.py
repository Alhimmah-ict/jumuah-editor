import hashlib
import json
import threading
import urllib.error
import urllib.request

import pytest

import fake_mirror as fm
from check_licenses import check

DATA = bytes(range(256)) * 40  # 10240 bytes


@pytest.fixture()
def mirror(tmp_path):
    (tmp_path / "blob.bin").write_bytes(DATA)
    srv = fm.make_server(tmp_path, 0)
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    yield f"http://127.0.0.1:{srv.server_port}", tmp_path
    srv.shutdown()
    srv.server_close()


def get(url, rng=None):
    req = urllib.request.Request(url, headers={"Range": rng} if rng else {})
    return urllib.request.urlopen(req, timeout=10)


def test_full_get(mirror):
    base, _ = mirror
    with get(f"{base}/blob.bin") as r:
        assert r.status == 200
        assert r.headers["Accept-Ranges"] == "bytes"
        assert r.read() == DATA


def test_open_ended_range_is_206(mirror):
    base, _ = mirror
    with get(f"{base}/blob.bin", "bytes=100-") as r:
        assert r.status == 206
        assert r.headers["Content-Range"] == f"bytes 100-{len(DATA) - 1}/{len(DATA)}"
        assert r.read() == DATA[100:]


def test_bounded_range(mirror):
    base, _ = mirror
    with get(f"{base}/blob.bin", "bytes=10-19") as r:
        assert r.status == 206
        assert r.headers["Content-Range"] == f"bytes 10-19/{len(DATA)}"
        assert r.read() == DATA[10:20]


def test_unsatisfiable_range_is_416(mirror):
    base, _ = mirror
    with pytest.raises(urllib.error.HTTPError) as e:
        get(f"{base}/blob.bin", f"bytes={len(DATA)}-")
    assert e.value.code == 416


def test_missing_and_traversal_are_404(mirror):
    base, _ = mirror
    for p in ("nope.bin", "..%2fblob.bin/../../x"):
        with pytest.raises(urllib.error.HTTPError) as e:
            get(f"{base}/{p}")
        assert e.value.code == 404


def test_rewrite_keeps_hashes_and_sizes():
    entries = [{"name": "a", "url": "https://x.example/dl/a-1.zip", "sha256": "ab" * 32, "size": 7, "platforms": ["linux-x64"]}]
    out = fm.rewrite_lock(entries, "http://127.0.0.1:9/")
    assert out[0]["url"] == "http://127.0.0.1:9/a-1.zip"
    assert out[0]["sha256"] == "ab" * 32 and out[0]["size"] == 7 and out[0]["platforms"] == ["linux-x64"]
    assert entries[0]["url"].startswith("https://x.example")  # input untouched


def test_rewrite_cli_in_place(tmp_path):
    lock = tmp_path / "l.json"
    lock.write_text(json.dumps([{"url": "https://h/p/f.tar.xz", "sha256": "0" * 64, "size": 1}]))
    assert fm.main(["rewrite", "--lock", str(lock), "--base-url", "http://127.0.0.1:1"]) == 0
    assert json.loads(lock.read_text())[0]["url"] == "http://127.0.0.1:1/f.tar.xz"


def test_fake_models_entry_is_valid_and_served(mirror):
    base, d = mirror
    ents = fm.fake_model_entries(d, base, count=2)
    assert check(ents, "model") == []
    e = ents[0]
    with get(e["url"]) as r:
        body = r.read()
    assert hashlib.sha256(body).hexdigest() == e["sha256"] and len(body) == e["size"]


def test_cache_key_depends_on_hash_and_os():
    ents = [
        {"url": "u/a", "sha256": "a" * 64, "platforms": ["linux-x64"]},
        {"url": "u/b", "sha256": "b" * 64, "platforms": ["win32-x64"]},
    ]
    assert fm.cache_key(ents, "linux-x64") != fm.cache_key(ents, "win32-x64")
    assert fm.cache_key(ents, "linux-x64") == fm.cache_key(ents, "linux-x64")
