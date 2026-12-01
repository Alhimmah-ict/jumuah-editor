"""CLI: python -m jumuah_engine serve | --selftest | download ..."""

from __future__ import annotations

import json
import sys


def main(argv: list[str]) -> int:
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    sys.stdin.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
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
    print(f"unknown command: {cmd}", file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
