"""Resumable, sha256-verified downloads (stdlib + truststore for OS certificates).

``download(entry, dest_dir)`` makes ONE attempt per call; callers retry. The file
is saved as ``<dest_dir>/<basename of the URL path>`` (percent-decoded), and
``.part`` is appended while it downloads. If a call fails (dropped connection,
etc.) the ``.part`` file is kept and the next call resumes it with ``Range``.
"""
import errno
import hashlib
import http.client
import re
import ssl
import time
import urllib.error
import urllib.request
from pathlib import Path
from urllib.parse import unquote, urlparse

import truststore

CHUNK = 64 * 1024
PROGRESS_INTERVAL = 0.1  # seconds -> at most ~10 callbacks per second
TIMEOUT = 30


class DownloadError(Exception):
    pass


class HashMismatch(DownloadError):
    pass


class DiskFull(DownloadError):
    pass


class IncompleteDownload(DownloadError, ConnectionError):
    """Connection ended before the expected number of bytes arrived."""


def select(entries, os, backend):
    """Entries for platform `os` (e.g. "win32-x64") whose backend is "any" or `backend`."""
    return [
        e for e in entries
        if os in e["platforms"] and e["backend"] in ("any", backend)
    ]


def planned_bytes(entries):
    return sum(e["size"] for e in entries)


def _open_part(path, mode):
    return open(path, mode)


def _is_disk_full(exc):
    return exc.errno == errno.ENOSPC or getattr(exc, "winerror", None) == 112


def _sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        while chunk := f.read(1 << 20):
            h.update(chunk)
    return h.hexdigest()


def tls_context() -> ssl.SSLContext:
    """Verifying TLS context backed by the OS trust store (CryptoAPI / Security.framework)."""
    return truststore.SSLContext(ssl.PROTOCOL_TLS_CLIENT)


_CTX = tls_context()
_ALLOWED = ("http", "https")


def _check_scheme(url):
    if urlparse(url).scheme.lower() not in _ALLOWED:
        raise DownloadError(f"only http/https URLs are allowed: {url}")


class _SchemeRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        _check_scheme(newurl)
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _open_url(url, start):
    _check_scheme(url)
    opener = urllib.request.build_opener(  # ProxyHandler honours HTTPS_PROXY by default
        urllib.request.HTTPSHandler(context=_CTX), _SchemeRedirect
    )
    headers = {"Accept-Encoding": "identity", "User-Agent": "JumuahEditor"}
    if start:
        headers["Range"] = f"bytes={start}-"
    try:
        return opener.open(urllib.request.Request(url, headers=headers), timeout=TIMEOUT)
    except urllib.error.HTTPError as e:
        if 300 <= e.code < 400:  # redirect refused (e.g. to a non-http scheme)
            e.close()
            raise DownloadError(f"redirect refused: {e.reason}") from None
        raise


_RESERVED = {"CON", "PRN", "AUX", "NUL"} | {f"{d}{i}" for d in ("COM", "LPT") for i in range(1, 10)}
_BAD_CHARS = ('/', chr(92), ':', chr(0))


def _safe_name(url):
    name = unquote(urlparse(url).path.rsplit("/", 1)[-1])
    if (
        not name or name in ('.', '..') or any(c in name for c in _BAD_CHARS)
        or Path(name).name != name
        or name[-1] in ". "
        or name.split(".")[0].strip().upper() in _RESERVED
    ):
        raise DownloadError(f"unsafe file name derived from {url}")
    return name


def _finish(part, final, expected):
    if _sha256_file(part) != expected:
        part.unlink(missing_ok=True)
        raise HashMismatch(f"sha256 mismatch for {final.name}")
    part.replace(final)
    return final


def download(entry, dest_dir, on_progress=None):
    _check_scheme(entry["url"])
    dest_dir = Path(dest_dir)
    name = _safe_name(entry["url"])
    dest_dir.mkdir(parents=True, exist_ok=True)
    final = dest_dir / name
    part = dest_dir / (name + ".part")
    if final.resolve().parent != dest_dir.resolve():
        raise DownloadError(f"file name escapes destination: {name}")
    expected = entry["sha256"].lower()
    total = entry["size"]

    if final.exists() and _sha256_file(final) == expected:
        return final
    if part.exists() and part.stat().st_size > total:
        part.unlink()
    start = part.stat().st_size if part.exists() else 0

    resp = None
    for _ in range(2):  # second pass only after a misaligned 206
        try:
            resp = _open_url(entry["url"], start)
        except urllib.error.HTTPError as e:
            e.close()
            if e.code == 416 and start:
                return _finish(part, final, expected)
            raise
        if resp.status == 206:
            m = re.match(r"bytes (\d+)-", resp.headers.get("Content-Range", ""))
            if not m or int(m.group(1)) != start:
                resp.close()
                if start == 0:
                    raise DownloadError("server returned a misaligned 206 for a full request")
                part.unlink(missing_ok=True)
                start = 0
                continue
        elif resp.status == 200:
            start = 0  # server ignored Range: restart
        break

    done = start
    last = 0.0
    try:
        with resp:
            try:
                f = _open_part(part, "ab" if start else "wb")
                with f:
                    while chunk := resp.read(CHUNK):
                        f.write(chunk)
                        done += len(chunk)
                        now = time.monotonic()
                        if on_progress and now - last >= PROGRESS_INTERVAL:
                            last = now
                            on_progress(done, total)
            except OSError as e:
                if _is_disk_full(e):
                    raise DiskFull(f"disk full while writing {part}") from e
                raise
    except http.client.IncompleteRead:
        raise IncompleteDownload(f"connection dropped at {done} of {total} bytes") from None
    if done < total:
        raise IncompleteDownload(f"connection dropped at {done} of {total} bytes")
    if on_progress:
        on_progress(done, total)
    return _finish(part, final, expected)

