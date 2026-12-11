"""Download the channel's Vrijdagpreek streams (<=720p) and write inventory.json.

    fetch_test_media.py --channel-url https://www.youtube.com/@alhimmah --limit 70 --out test-media/

Resumable (yt-dlp --download-archive). Never uses browser cookies. Child processes are run
with argument arrays. yt-dlp is run as `python -m yt_dlp`: either via `uv run --with yt-dlp`
(default) or, when IT policy blocks venvs, from a --ytdlp-path dir (uv pip install --target)."""
from __future__ import annotations

import argparse
import itertools
import json
import os
import shutil
import statistics
import subprocess
import sys
from fractions import Fraction
from pathlib import Path

TITLE_WORD = "vrijdagpreek"
FORMAT = "bv*[height<=720]+ba/b[height<=720]"
MIN_FREE_GB = 20
RATE_TOLERANCE = Fraction(2, 1000)  # r vs avg frame rate may differ by 0.2% (e.g. 30 vs 29.97)
PTS_CV_LIMIT = 0.05  # coefficient of variation of packet spacing in the 60 s sample
BOT_MARKERS = ("sign in to confirm", "confirm you're not a bot", "confirm you’re not a bot")


class BotBlocked(RuntimeError):
    pass


def is_target_title(title: str) -> bool:
    return TITLE_WORD in (title or "").casefold()


def parse_rate(text: str | None) -> Fraction | None:
    try:
        r = Fraction(text or "")
    except (ValueError, ZeroDivisionError):
        return None
    return r if r > 0 else None


def rates_differ(r_rate: str | None, avg_rate: str | None) -> bool:
    r, a = parse_rate(r_rate), parse_rate(avg_rate)
    if r is None or a is None:
        return r != a
    return abs(r - a) / r > RATE_TOLERANCE


def pts_irregular(pts: list[float]) -> bool:
    """True when sorted packet timestamps are unevenly spaced (variable frame rate)."""
    ts = sorted(pts)
    deltas = [b - a for a, b in itertools.pairwise(ts)]
    if len(deltas) < 3:
        return False
    mean = statistics.fmean(deltas)
    return mean > 0 and statistics.pstdev(deltas) / mean > PTS_CV_LIMIT


def decide_vfr(r_rate: str | None, avg_rate: str | None, pts: list[float]) -> bool:
    return rates_differ(r_rate, avg_rate) or pts_irregular(pts)


def build_row(name: str, probe: dict, pts: list[float], *, video_id: str | None = None,
              date: str | None = None, title: str | None = None) -> dict:
    v = next((s for s in probe.get("streams", []) if s.get("codec_type") == "video"), {})
    fmt = probe.get("format", {})
    avg = parse_rate(v.get("avg_frame_rate"))
    return {
        "file": name, "video_id": video_id, "date": date, "title": title,
        "duration_s": round(float(fmt.get("duration") or v.get("duration") or 0), 3),
        "size_bytes": int(fmt.get("size") or 0),
        "width": v.get("width"), "height": v.get("height"),
        "r_frame_rate": v.get("r_frame_rate"), "avg_frame_rate": v.get("avg_frame_rate"),
        "fps": round(float(avg), 3) if avg else None,
        "vfr": decide_vfr(v.get("r_frame_rate"), v.get("avg_frame_rate"), pts),
    }


def free_space_ok(free_bytes: int, min_gb: int = MIN_FREE_GB) -> bool:
    return free_bytes >= min_gb * 1024**3


def parse_name(name: str) -> tuple[str | None, str | None]:
    """'20250404_abc123.mp4' -> ('2025-04-04', 'abc123')."""
    stem = Path(name).stem
    d, _, vid = stem.partition("_")
    if len(d) == 8 and d.isdigit():
        return f"{d[:4]}-{d[4:6]}-{d[6:]}", vid or None
    return None, stem


def ytdlp_cmd(args_py: str, ytdlp_path: str | None, uv: str) -> tuple[list[str], dict]:
    env = dict(os.environ)
    if ytdlp_path:
        env["PYTHONPATH"] = ytdlp_path
        return [args_py, "-m", "yt_dlp"], env
    return [uv, "run", "--with", "yt-dlp", "python", "-m", "yt_dlp"], env


def run_ytdlp(base: list[str], env: dict, extra: list[str]) -> subprocess.CompletedProcess:
    return subprocess.run([*base, *extra], check=False, env=env, capture_output=True, text=True,
                          encoding="utf-8", errors="replace")


def check_bot(text: str) -> None:
    low = text.casefold()
    if any(m in low for m in BOT_MARKERS):
        raise BotBlocked(text.strip()[-600:])


def list_candidates(base, env, channel_url, limit):
    seen, out = set(), []
    for tab in ("streams", "videos"):
        r = run_ytdlp(base, env, ["--flat-playlist", "--print", "%(id)s\t%(title)s\t%(duration)s",
                                  f"{channel_url.rstrip('/')}/{tab}"])
        check_bot(r.stderr)
        for line in r.stdout.splitlines():
            vid, _, rest = line.partition("\t")
            title, _, dur = rest.rpartition("\t")
            if vid and vid not in seen and is_target_title(title):
                seen.add(vid)
                out.append({"id": vid, "title": title, "duration": dur})
    return out[:limit]


def ffprobe_json(ffprobe: Path, path: Path, args: list[str]) -> dict:
    r = subprocess.run([str(ffprobe), "-v", "error", "-of", "json", *args, str(path)],
                       capture_output=True, text=True, encoding="utf-8", check=True)
    return json.loads(r.stdout)


def probe_file(ffprobe: Path, path: Path) -> tuple[dict, list[float]]:
    info = ffprobe_json(ffprobe, path, [
        "-select_streams", "v:0", "-show_entries",
        "stream=codec_type,width,height,r_frame_rate,avg_frame_rate,duration:format=duration,size"])
    pk = ffprobe_json(ffprobe, path, [
        "-select_streams", "v:0", "-read_intervals", "%+60",
        "-show_entries", "packet=pts_time"])
    pts = [float(p["pts_time"]) for p in pk.get("packets", []) if "pts_time" in p]
    return info, pts


def build_inventory(ffprobe: Path, folder: Path, titles: dict[str, str]) -> list[dict]:
    rows = []
    for f in sorted(folder.glob("*.mp4")):
        date, vid = parse_name(f.name)
        info, pts = probe_file(ffprobe, f)
        rows.append(build_row(f.name, info, pts, video_id=vid, date=date, title=titles.get(vid)))
    return rows


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--channel-url", default="https://www.youtube.com/@alhimmah")
    ap.add_argument("--limit", type=int, default=70)
    ap.add_argument("--out", default="test-media/")
    ap.add_argument("--ffmpeg-dir", help="dir with paths.json (engine download CLI output)")
    ap.add_argument("--ytdlp-path", help="dir with yt-dlp installed via uv pip --target")
    ap.add_argument("--uv", default="uv")
    ap.add_argument("--inventory-only", action="store_true")
    a = ap.parse_args(argv)
    out = Path(a.out)
    vids = out / "videos"
    vids.mkdir(parents=True, exist_ok=True)
    ffdir = Path(a.ffmpeg_dir or os.environ.get("JUMUAH_FFMPEG_DIR") or out / "ffmpeg")
    paths = json.loads((ffdir / "paths.json").read_text(encoding="utf-8"))
    ffmpeg, ffprobe = Path(paths["ffmpeg"]), Path(paths["ffprobe"])
    base, env = ytdlp_cmd(sys.executable, a.ytdlp_path, a.uv)
    titles_file = out / "titles.json"
    titles = json.loads(titles_file.read_text(encoding="utf-8")) if titles_file.is_file() else {}
    failures, status = [], 0
    if not a.inventory_only:
        try:
            cands = list_candidates(base, env, a.channel_url, a.limit)
            titles.update({c["id"]: c["title"] for c in cands})
            titles_file.write_text(json.dumps(titles, ensure_ascii=False, indent=1), "utf-8")
            print(f"{len(cands)} matching videos", flush=True)
            for i, c in enumerate(cands, 1):
                if not free_space_ok(shutil.disk_usage(out).free):
                    print(f"STOP: under {MIN_FREE_GB} GB free; rerun to resume", flush=True)
                    status = 4
                    break
                r = run_ytdlp(base, env, [
                    "--download-archive", str(out / "archive.txt"), "-f", FORMAT,
                    "--merge-output-format", "mp4", "--no-playlist", "--windows-filenames",
                    "--ffmpeg-location", str(ffmpeg.parent), "--no-progress",
                    "--retries", "10", "--fragment-retries", "10",
                    "-o", str(vids / "%(upload_date)s_%(id)s.%(ext)s"),
                    f"https://www.youtube.com/watch?v={c['id']}"])
                check_bot(r.stderr)
                if r.returncode:
                    failures.append({"id": c["id"], "error": r.stderr.strip()[-300:]})
                err = r.stderr.strip()[-200:] if r.returncode else ""
                print(f"[{i}/{len(cands)}] {c['id']} rc={r.returncode} {err}", flush=True)
        except BotBlocked as e:
            print(f"BLOCKED by YouTube bot check: {e}", file=sys.stderr)
            return 3
    rows = build_inventory(ffprobe, vids, titles)
    (out / "inventory.json").write_text(
        json.dumps({"files": rows, "failures": failures}, ensure_ascii=False, indent=1), "utf-8")
    print(f"inventory: {len(rows)} files, {len(failures)} failures")
    return status


if __name__ == "__main__":
    sys.exit(main())
