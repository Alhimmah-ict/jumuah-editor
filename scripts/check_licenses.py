"""Licence checker for lock files and the licence register."""
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PLATFORMS = {"darwin-arm64", "win32-x64", "linux-x64"}
BACKENDS = {"any", "mlx", "cuda12", "cpu"}
KINDS = {"model", "ffmpeg", "python-mirror"}
ARCHIVES = {"none", "zip", "tar.xz"}
SHA_RE = re.compile(r"^[0-9a-f]{64}$")
NC_RE = re.compile(r"(^|-)NC(-|$)|non-?commercial", re.I)
# Kinds whose GPL licensing is acceptable (separate process, never bundled).
GPL_OK_KINDS = {"ffmpeg"}
# Register scopes that must stay GPL-free.
GPL_FREE_SCOPES = {"app", "engine"}


def _licence_problems(spdx, allow_gpl):
    if not isinstance(spdx, str) or not spdx.strip():
        return ["missing spdx"]
    out = []
    if "AGPL" in spdx.upper():
        out.append(f"AGPL licence not allowed ({spdx})")
    if NC_RE.search(spdx):
        out.append(f"non-commercial licence not allowed ({spdx})")
    if "GPL" in spdx.upper() and "AGPL" not in spdx.upper() and not allow_gpl:
        # LGPL is allowed (dynamic linking / separate use); plain GPL is not.
        if not re.search(r"\bLGPL", spdx.upper()):
            out.append(f"GPL licence not allowed here ({spdx})")
    return out


def check(entries, kind):
    """Return a list of violation strings for lock entries of the given kind."""
    violations = []
    for i, e in enumerate(entries):
        name = e.get("name") or f"#{i}"
        tag = f"[{kind}] {name}"
        probs = _licence_problems(e.get("spdx"), kind in GPL_OK_KINDS)
        if not e.get("name"):
            probs.append("missing name")
        if not e.get("url"):
            probs.append("missing url")
        if not SHA_RE.match(str(e.get("sha256", ""))):
            probs.append("sha256 must be 64 lowercase hex chars")
        if not e.get("license_source"):
            probs.append("missing license_source")
        if not isinstance(e.get("size"), int) or isinstance(e.get("size"), bool):
            probs.append("size must be an int")
        pl = e.get("platforms")
        if not isinstance(pl, list) or not pl or not set(pl) <= PLATFORMS:
            probs.append("invalid platforms")
        if e.get("backend") not in BACKENDS:
            probs.append("invalid backend")
        if e.get("kind") != kind:
            probs.append(f"entry kind {e.get('kind')!r} does not match lock kind {kind!r}")
        elif e.get("kind") not in KINDS:
            probs.append("invalid kind")
        if e.get("archive") not in ARCHIVES:
            probs.append("invalid archive")
        violations += [f"{tag}: {p}" for p in probs]
    return violations


def check_register(entries):
    violations = []
    for i, e in enumerate(entries):
        name = e.get("name") or f"#{i}"
        allow_gpl = e.get("scope") not in GPL_FREE_SCOPES
        violations += [f"[register] {name}: {p}" for p in _licence_problems(e.get("spdx"), allow_gpl)]
    return violations


def main():
    violations = []
    for fname, kind in (("models.lock.json", "model"), ("ffmpeg.lock.json", "ffmpeg")):
        entries = json.loads((ROOT / "locks" / fname).read_text(encoding="utf-8"))
        violations += check(entries, kind)
    reg = json.loads((ROOT / "licenses" / "register.json").read_text(encoding="utf-8"))
    violations += check_register(reg)
    for v in violations:
        print(v, file=sys.stderr)
    return 1 if violations else 0


if __name__ == "__main__":
    sys.exit(main())
