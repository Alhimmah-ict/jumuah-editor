"""Stdlib-only fake download mirror for the nightly provisioning CI (tier 2).

Subcommands:
  serve        serve a directory on 127.0.0.1 with Range support (200 / 206 / 416)
  fetch        download the real archives a lock file lists for one OS into a directory (sha256 checked)
  key          print a cache key (sha256 over the archive hashes) for one OS
  rewrite      point every URL in a lock file at the mirror, keeping sha256 and size
  fake-models  write tiny fake model files plus a models lock that points at the mirror

Files are looked up by the last path segment of the request only, so nothing outside the directory is reachable.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import sys
import urllib.request
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse

CHUNK = 1 << 20


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while chunk := f.read(CHUNK):
            h.update(chunk)
    return h.hexdigest()


def basename_of(url: str) -> str:
    return unquote(urlparse(url).path.rsplit("/", 1)[-1])


# ---------------------------------------------------------------- server

_RANGE = re.compile(r"^bytes=(\d*)-(\d*)$")


def parse_range(header: str, size: int):
    """Return (start, end_inclusive), None when absent/unsupported (serve whole file), or 'bad' for a 416."""
    m = _RANGE.match((header or "").strip())
    if not m:
        return None
    first, last = m.groups()
    if not first and not last:
        return None
    if not first:  # suffix: last N bytes
        n = int(last)
        if n == 0:
            return "bad"
        return max(size - n, 0), size - 1
    start = int(first)
    end = min(int(last), size - 1) if last else size - 1
    if start >= size or end < start:
        return "bad"
    return start, end


def make_handler(root: Path):
    root = root.resolve()

    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"
        server_version = "FakeMirror/1"

        def log_message(self, fmt, *args):  # quiet by default; stderr is captured by CI logs anyway
            sys.stderr.write("[mirror] " + (fmt % args) + "\n")

        def _target(self):
            name = unquote(urlparse(self.path).path.rsplit("/", 1)[-1])
            if not name or name in (".", "..") or "/" in name or "\\" in name:
                return None
            p = root / name
            return p if p.is_file() and p.resolve().parent == root else None

        def _serve(self, head: bool):
            p = self._target()
            if p is None:
                self.send_error(HTTPStatus.NOT_FOUND)
                return
            size = p.stat().st_size
            rng = parse_range(self.headers.get("Range", ""), size)
            if rng == "bad":
                self.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
                self.send_header("Content-Range", f"bytes */{size}")
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            if rng is None:
                start, end, status = 0, size - 1, HTTPStatus.OK
            else:
                start, end = rng
                status = HTTPStatus.PARTIAL_CONTENT
            length = end - start + 1 if size else 0
            self.send_response(status)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Content-Length", str(length))
            if status == HTTPStatus.PARTIAL_CONTENT:
                self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
            self.end_headers()
            if head or not length:
                return
            with open(p, "rb") as f:
                f.seek(start)
                left = length
                while left:
                    chunk = f.read(min(CHUNK, left))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    left -= len(chunk)

        def do_GET(self):
            self._serve(False)

        def do_HEAD(self):
            self._serve(True)

    return Handler


def make_server(root: Path, port: int = 0) -> ThreadingHTTPServer:
    srv = ThreadingHTTPServer(("127.0.0.1", port), make_handler(root))
    srv.daemon_threads = True
    return srv


# ---------------------------------------------------------------- lock helpers

def entries_for(entries: list[dict], os_id: str) -> list[dict]:
    return [e for e in entries if os_id in e.get("platforms", [])]


def rewrite_lock(entries: list[dict], base_url: str) -> list[dict]:
    base = base_url.rstrip("/")
    out = []
    for e in entries:
        n = dict(e)
        n["url"] = f"{base}/{basename_of(e['url'])}"
        out.append(n)
    return out


def fake_model_entries(dest: Path, base_url: str, count: int = 2, size: int = 4096) -> list[dict]:
    """Write `count` tiny deterministic files into dest and return models-lock entries pointing at the mirror."""
    dest.mkdir(parents=True, exist_ok=True)
    base = base_url.rstrip("/")
    out = []
    for i in range(count):
        name = f"fake-model-{i}.bin"
        data = hashlib.sha256(f"fake-model-{i}".encode()).digest() * (size // 32)
        (dest / name).write_bytes(data)
        out.append({
            "name": f"fake-model-{i}",
            "url": f"{base}/{name}",
            "sha256": hashlib.sha256(data).hexdigest(),
            "size": len(data),
            "spdx": "MIT",
            "license_source": "https://example.invalid/fake-model-license",
            "platforms": ["win32-x64", "darwin-arm64", "linux-x64"],
            "backend": "any",
            "kind": "model",
            "archive": "none",
        })
    return out


def cache_key(entries: list[dict], os_id: str) -> str:
    sel = sorted(e["sha256"] for e in entries_for(entries, os_id))
    return hashlib.sha256("\n".join(sel).encode()).hexdigest()[:32]


def fetch_archives(entries: list[dict], os_id: str, dest: Path) -> list[Path]:
    dest.mkdir(parents=True, exist_ok=True)
    got = []
    for e in entries_for(entries, os_id):
        target = dest / basename_of(e["url"])
        if not (target.exists() and sha256_file(target) == e["sha256"].lower()):
            part = target.with_name(target.name + ".part")
            req = urllib.request.Request(e["url"], headers={"User-Agent": "JumuahEditor-CI"})
            with urllib.request.urlopen(req, timeout=120) as r, open(part, "wb") as f:
                while chunk := r.read(CHUNK):
                    f.write(chunk)
            if sha256_file(part) != e["sha256"].lower():
                part.unlink(missing_ok=True)
                raise SystemExit(f"sha256 mismatch for {e['url']}")
            part.replace(target)
        got.append(target)
    return got


# ---------------------------------------------------------------- CLI

def _load(p: str) -> list[dict]:
    return json.loads(Path(p).read_text(encoding="utf-8"))


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(prog="fake_mirror")
    sub = ap.add_subparsers(dest="cmd", required=True)
    s = sub.add_parser("serve")
    s.add_argument("--dir", required=True)
    s.add_argument("--port", type=int, default=18765)
    f = sub.add_parser("fetch")
    f.add_argument("--lock", required=True)
    f.add_argument("--os", required=True)
    f.add_argument("--dir", required=True)
    k = sub.add_parser("key")
    k.add_argument("--lock", required=True)
    k.add_argument("--os", required=True)
    r = sub.add_parser("rewrite")
    r.add_argument("--lock", required=True)
    r.add_argument("--base-url", required=True)
    r.add_argument("--out")
    m = sub.add_parser("fake-models")
    m.add_argument("--dir", required=True)
    m.add_argument("--base-url", required=True)
    m.add_argument("--out", required=True)
    m.add_argument("--count", type=int, default=2)
    a = ap.parse_args(argv)

    if a.cmd == "serve":
        srv = make_server(Path(a.dir), a.port)
        print(f"mirror serving {a.dir} on http://127.0.0.1:{srv.server_port}", flush=True)
        try:
            srv.serve_forever()
        except KeyboardInterrupt:
            pass
    elif a.cmd == "fetch":
        for p in fetch_archives(_load(a.lock), a.os, Path(a.dir)):
            print(p)
    elif a.cmd == "key":
        print(cache_key(_load(a.lock), a.os))
    elif a.cmd == "rewrite":
        new = rewrite_lock(_load(a.lock), a.base_url)
        Path(a.out or a.lock).write_text(json.dumps(new, indent=2) + "\n", encoding="utf-8")
    elif a.cmd == "fake-models":
        ents = fake_model_entries(Path(a.dir), a.base_url, a.count)
        Path(a.out).write_text(json.dumps(ents, indent=2) + "\n", encoding="utf-8")
    return 0


if __name__ == "__main__":
    sys.exit(main())
