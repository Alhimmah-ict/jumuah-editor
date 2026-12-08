"""CI helper: print the directory holding ffmpeg and ffprobe recorded in <dest>/paths.json.

If the two binaries live in different directories (macOS ships them in separate
archives), copy them into <dest>/combined so one directory has both."""
import json
import shutil
import sys
from pathlib import Path

dest = Path(sys.argv[1])
paths = json.loads((dest / "paths.json").read_text(encoding="utf-8"))
ffmpeg, ffprobe = Path(paths["ffmpeg"]), Path(paths["ffprobe"])
if ffmpeg.parent != ffprobe.parent:
    out = dest / "combined"
    out.mkdir(exist_ok=True)
    for p in (ffmpeg, ffprobe):
        shutil.copy2(p, out / p.name)
    ffmpeg = out / ffmpeg.name
print(ffmpeg.parent)
