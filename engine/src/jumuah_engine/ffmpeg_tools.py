"""Install and probe the downloaded ffmpeg/ffprobe (separate GPL processes, never bundled)."""
from __future__ import annotations

import json
import shutil
import subprocess
import sys
import tarfile
import zipfile
from pathlib import Path

ENCODERS = ("h264_videotoolbox", "h264_nvenc", "h264_qsv", "libx264")
ENCODE_TIMEOUT = 20
_WIN = sys.platform == "win32"
_EXE = ".exe" if _WIN else ""
_NOWIN = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def _run(args, timeout):
    return subprocess.run(
        [str(a) for a in args], check=False, capture_output=True, timeout=timeout,
        creationflags=_NOWIN, stdin=subprocess.DEVNULL,
    )


def _extract_zip(archive: Path, dest: Path) -> None:
    root = dest.resolve()
    with zipfile.ZipFile(archive) as z:
        for info in z.infolist():
            target = (dest / info.filename).resolve()
            if target != root and root not in target.parents:
                raise ValueError(f"unsafe path in archive: {info.filename}")
        z.extractall(dest)


def _extract_tar(archive: Path, dest: Path) -> None:
    with tarfile.open(archive, "r:xz") as t:
        t.extractall(dest, filter="data")


def _find(tree: Path, name: str) -> Path | None:
    for cand in (name + _EXE, name):
        for p in sorted(tree.rglob(cand)):
            if p.is_file() and not any(part == "__MACOSX" for part in p.parts):
                return p
    return None


def _write_paths(dest: Path, ffmpeg: Path | None, ffprobe: Path | None) -> None:
    data = {}
    f = dest / "paths.json"
    if f.is_file():
        data = json.loads(f.read_text(encoding="utf-8"))
    if ffmpeg:
        data["ffmpeg"] = str(ffmpeg)
    if ffprobe:
        data["ffprobe"] = str(ffprobe)
    f.write_text(json.dumps(data), encoding="utf-8")


def install(archive: Path, kind: str, dest: Path, require_both: bool = True):
    """Extract `archive` into `dest`, chmod +x, merge into dest/paths.json.

    Returns (ffmpeg, ffprobe). Some builds (macOS) ship each binary in its own
    archive: call once per archive with require_both=False; the result is
    merged with what is already recorded in paths.json (missing -> None)."""
    archive, dest = Path(archive), Path(dest)
    dest.mkdir(parents=True, exist_ok=True)
    if kind in ("zip", "tar.xz"):
        stem = archive.name.removesuffix(".xz").removesuffix(".tar").removesuffix(".zip")
        if stem in ("", ".", "..") or "/" in stem or chr(92) in stem:
            raise ValueError(f"unsafe archive name: {archive.name}")
        tree, tmp = dest / stem, dest / f".tmp-{stem}"
        for d in (tree, tmp):
            if d.resolve().parent != dest.resolve():
                raise ValueError(f"unsafe archive name: {archive.name}")
        # Extract beside the target first; the old build is only replaced once the
        # new one extracted and contains what is required.
        shutil.rmtree(tmp, ignore_errors=True)
        tmp.mkdir()
        try:
            (_extract_zip if kind == "zip" else _extract_tar)(archive, tmp)
            ffm, ffp = _find(tmp, "ffmpeg"), _find(tmp, "ffprobe")
            if require_both and not (ffm and ffp):
                raise FileNotFoundError("ffmpeg/ffprobe not found in archive")
            shutil.rmtree(tree, ignore_errors=True)
            tmp.rename(tree)
        except BaseException:
            shutil.rmtree(tmp, ignore_errors=True)
            raise
        ffm = tree / ffm.relative_to(tmp) if ffm else None
        ffp = tree / ffp.relative_to(tmp) if ffp else None
    elif kind == "none":
        ffm, ffp = _find(dest, "ffmpeg"), _find(dest, "ffprobe")
        if require_both and not (ffm and ffp):
            raise FileNotFoundError("ffmpeg/ffprobe not found in archive")
    else:
        raise ValueError(f"unknown archive kind: {kind}")
    if not _WIN:
        for p in (ffm, ffp):
            if p:
                p.chmod(p.stat().st_mode | 0o755)
    _write_paths(dest, ffm, ffp)
    merged = json.loads((dest / "paths.json").read_text(encoding="utf-8"))
    return (Path(merged["ffmpeg"]) if "ffmpeg" in merged else None,
            Path(merged["ffprobe"]) if "ffprobe" in merged else None)


def install_existing(ffmpeg: Path, ffprobe: Path, dest: Path) -> None:
    """Record binaries that are already on disk (dev setups) without copying."""
    dest = Path(dest)
    dest.mkdir(parents=True, exist_ok=True)
    _write_paths(dest, Path(ffmpeg), Path(ffprobe))


def load_paths(ffmpeg_dir) -> tuple[Path, Path]:
    f = Path(ffmpeg_dir) / "paths.json"
    if not f.is_file():
        raise FileNotFoundError(f"ffmpeg not installed ({f})")
    d = json.loads(f.read_text(encoding="utf-8"))
    for key in ("ffmpeg", "ffprobe"):
        if not d.get(key):
            raise FileNotFoundError(f"{key} not installed ({f})")
    return Path(d["ffmpeg"]), Path(d["ffprobe"])


def ffprobe_duration(ffprobe: Path, media: Path) -> float:
    r = _run([ffprobe, "-v", "error", "-show_entries", "format=duration",
              "-of", "default=noprint_wrappers=1:nokey=1", str(media)], 60)
    if r.returncode != 0:
        raise RuntimeError(f"ffprobe failed: {r.stderr.decode('utf-8', 'replace').strip()}")
    return float(r.stdout.decode().strip())


def probe_encoder(ffmpeg: Path, encoder: str) -> bool:
    """True only if a real 1 s test encode succeeds."""
    try:
        r = _run([ffmpeg, "-nostdin", "-hide_banner", "-loglevel", "error", "-f", "lavfi",
                  "-i", "testsrc=size=320x240:rate=25", "-t", "1", "-pix_fmt", "yuv420p",
                  "-c:v", encoder, "-f", "null", "-"], ENCODE_TIMEOUT)
    except (subprocess.TimeoutExpired, OSError):
        return False
    return r.returncode == 0


def detect_encoders(ffmpeg: Path) -> dict[str, bool]:
    return {e: probe_encoder(ffmpeg, e) for e in ENCODERS}


def has_filters(ffmpeg: Path, names) -> dict[str, bool]:
    try:
        r = _run([ffmpeg, "-nostdin", "-hide_banner", "-filters"], ENCODE_TIMEOUT)
    except (subprocess.TimeoutExpired, OSError):
        return dict.fromkeys(names, False)
    if r.returncode != 0:
        return dict.fromkeys(names, False)
    present = set()
    for line in r.stdout.decode("utf-8", "replace").splitlines():
        parts = line.split()
        if len(parts) >= 2 and 2 <= len(parts[0]) <= 3 and set(parts[0]) <= set("TSC."):  # flags, then name
            present.add(parts[1])
    return {n: n in present for n in names}
