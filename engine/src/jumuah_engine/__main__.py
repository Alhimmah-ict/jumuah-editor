"""CLI: python -m jumuah_engine serve | --selftest | download ..."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path


def _download(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(prog="jumuah_engine download")
    ap.add_argument("--lock", required=True)
    ap.add_argument("--os", required=True, choices=["darwin-arm64", "win32-x64", "linux-x64"])
    ap.add_argument("--backend", required=True, choices=["mlx", "cuda12", "cpu", "any"])
    ap.add_argument("--dest", required=True)
    ap.add_argument("--install-ffmpeg", action="store_true")
    try:
        a = ap.parse_args(argv)
    except SystemExit:
        print(json.dumps({"error": "invalid arguments"}))
        return 2
    try:
        from . import downloads, ffmpeg_tools

        entries = json.loads(Path(a.lock).read_text(encoding="utf-8"))
        chosen = downloads.select(entries, a.os, a.backend)
        if not chosen:
            raise RuntimeError(f"no downloads for platform {a.os!r} and backend {a.backend!r}")
        dest = Path(a.dest)
        installed = []
        for e in chosen:
            archive = downloads.download(e, dest)
            if a.install_ffmpeg and e["kind"] == "ffmpeg":
                ffmpeg_tools.install(archive, e["archive"], dest, require_both=False)
            installed.append(archive.name)
        if a.install_ffmpeg:
            ffmpeg_tools.load_paths(dest)  # both ffmpeg and ffprobe must be recorded
        print(json.dumps({"installed": installed}))
        return 0
    except Exception as e:  # noqa: BLE001 - reported as JSON for the app
        print(json.dumps({"error": f"{type(e).__name__}: {e}"}))
        return 1


def main(argv: list[str]) -> int:
    for stream, kw in ((sys.stdout, {"newline": "\n"}), (sys.stdin, {}), (sys.stderr, {})):
        if hasattr(stream, "reconfigure"):  # absent when captured (tests)
            stream.reconfigure(encoding="utf-8", **kw)
    from .methods import default_registry, selftest
    from .rpc import Server

    cmd = argv[0] if argv else "serve"
    if cmd == "--selftest":
        result = selftest()
        print(json.dumps(result))
        return 0 if result["ok"] else 1
    if cmd == "serve":
        server = Server({}, sys.stdin, sys.stdout)
        server.registry = default_registry(notify=server.notify)
        server.serve()
        return 0
    if cmd == "download":
        return _download(argv[1:])
    print(f"unknown command: {cmd}", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
