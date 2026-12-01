import io
import json
import os
import subprocess
import sys
import tarfile
import zipfile
from pathlib import Path

import pytest

from jumuah_engine import ffmpeg_tools as ft
from jumuah_engine.methods import ffmpeg_registry, projects_registry

EXE = ".exe" if sys.platform == "win32" else ""
NOWIN = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def make_zip(path, members):
    with zipfile.ZipFile(path, "w") as z:
        for name, data in members.items():
            z.writestr(name, data)


def test_install_extracts_and_writes_paths(tmp_path):
    z = tmp_path / "a.zip"
    make_zip(z, {f"build-1/bin/ffmpeg{EXE}": b"x", f"build-1/bin/ffprobe{EXE}": b"y"})
    dest = tmp_path / "dest dir é"
    ffm, ffp = ft.install(z, "zip", dest)
    assert ffm.name == f"ffmpeg{EXE}" and ffm.read_bytes() == b"x"
    assert ffp.name == f"ffprobe{EXE}" and ffp.is_file()
    data = json.loads((dest / "paths.json").read_text(encoding="utf-8"))
    assert data == {"ffmpeg": str(ffm), "ffprobe": str(ffp)}
    assert ft.load_paths(dest) == (ffm, ffp)


def test_install_rejects_zip_slip(tmp_path):
    z = tmp_path / "bad.zip"
    make_zip(z, {"../evil.txt": b"x", f"ffmpeg{EXE}": b"x", f"ffprobe{EXE}": b"y"})
    with pytest.raises(ValueError):
        ft.install(z, "zip", tmp_path / "dest")
    assert not (tmp_path / "evil.txt").exists()


def test_install_missing_binary_fails_unless_partial(tmp_path):
    z = tmp_path / "a.zip"
    make_zip(z, {"ffmpeg": b"x", "__MACOSX/._ffmpeg": b"junk"})
    with pytest.raises(FileNotFoundError):
        ft.install(z, "zip", tmp_path / "d1")
    ffm, ffp = ft.install(z, "zip", tmp_path / "d2", require_both=False)
    assert ffm.is_file() and ffp is None
    z2 = tmp_path / "b.zip"
    make_zip(z2, {"ffprobe": b"y"})
    ffm2, ffp2 = ft.install(z2, "zip", tmp_path / "d2", require_both=False)
    assert ffm2 == ffm and ffp2.is_file()  # merged with the earlier install
    assert ft.load_paths(tmp_path / "d2") == (ffm, ffp2)


def test_partial_install_is_not_configured(tmp_path):
    data = tmp_path / "data"
    z = tmp_path / "a.zip"
    make_zip(z, {"ffmpeg": b"x"})
    ft.install(z, "zip", data / "ffmpeg", require_both=False)
    with pytest.raises(FileNotFoundError, match="ffprobe not installed"):
        ft.load_paths(data / "ffmpeg")
    src = tmp_path / "s.mkv"
    src.write_bytes(b"abc")
    with pytest.raises(NotImplementedError, match="ffprobe not configured"):
        projects_registry(data, tmp_path / "lib")["projects.import"](str(src), "2026-11-27")
    with pytest.raises(NotImplementedError, match="ffmpeg not configured"):
        ffmpeg_registry(data)["ffmpeg.capabilities"]()


def test_reinstall_uses_fresh_dir(tmp_path):
    dest = tmp_path / "dest"
    a, b = tmp_path / "build-a.zip", tmp_path / "build-b.zip"
    make_zip(a, {f"old/bin/ffmpeg{EXE}": b"A", f"old/bin/ffprobe{EXE}": b"A"})
    make_zip(b, {f"new/ffmpeg{EXE}": b"B", f"new/ffprobe{EXE}": b"B"})
    ft.install(a, "zip", dest)
    ffm, ffp = ft.install(b, "zip", dest)
    assert ffm.read_bytes() == b"B" and "build-b" in ffm.parts
    assert ft.load_paths(dest) == (ffm, ffp)
    # same archive again wipes its own dir first; leftovers cannot satisfy require_both
    c = tmp_path / "build-b.zip"
    make_zip(c, {f"new/ffmpeg{EXE}": b"C"})
    with pytest.raises(FileNotFoundError):
        ft.install(c, "zip", dest)


@pytest.mark.parametrize("name", ["..zip", ".zip", "...zip", ".tar.xz"])
def test_degenerate_archive_names_rejected(tmp_path, name):
    dest = tmp_path / "work" / "dest"
    dest.mkdir(parents=True)
    keep = dest / "keep.txt"
    keep.write_text("k")
    sibling = tmp_path / "work" / "sibling.txt"
    sibling.write_text("s")
    arc = tmp_path / name
    if name.endswith(".zip"):
        make_zip(arc, {"ffmpeg": b"x", "ffprobe": b"y"})
        kind = "zip"
    else:
        _tar(arc, [("ffmpeg", "file", b"x"), ("ffprobe", "file", b"y")])
        kind = "tar.xz"
    with pytest.raises(ValueError):
        ft.install(arc, kind, dest)
    assert keep.exists() and sibling.exists() and dest.is_dir()


def test_failed_reinstall_keeps_working_build(tmp_path):
    dest = tmp_path / "dest"
    good = tmp_path / "build.zip"
    make_zip(good, {f"bin/ffmpeg{EXE}": b"G", f"bin/ffprobe{EXE}": b"G"})
    ffm, ffp = ft.install(good, "zip", dest)
    before = (dest / "paths.json").read_text(encoding="utf-8")
    for bad_members in ({"../evil": b"x", "ffmpeg": b"x", "ffprobe": b"x"}, {"ffmpeg": b"x"}):
        make_zip(good, bad_members)  # same archive name, now broken
        with pytest.raises((ValueError, FileNotFoundError)):
            ft.install(good, "zip", dest)
        assert ffm.read_bytes() == b"G" and ffp.is_file()
        assert (dest / "paths.json").read_text(encoding="utf-8") == before
        assert not (dest / ".tmp-build").exists()
    assert ft.load_paths(dest) == (ffm, ffp)


def _tar(path, members):
    with tarfile.open(path, "w:xz") as t:
        for name, kind, data in members:
            ti = tarfile.TarInfo(name)
            if kind == "file":
                ti.size = len(data)
                t.addfile(ti, io.BytesIO(data))
            else:
                ti.type = tarfile.SYMTYPE
                ti.linkname = data
                t.addfile(ti)


def test_tar_install_ok_and_unsafe_rejected(tmp_path):
    good = tmp_path / "g.tar.xz"
    _tar(good, [("x/bin/ffmpeg", "file", b"x"), ("x/bin/ffprobe", "file", b"y")])
    ffm, ffp = ft.install(good, "tar.xz", tmp_path / "d")
    assert ffm.read_bytes() == b"x" and ffp.is_file()
    for i, members in enumerate((
        [("../evil.txt", "file", b"x")],
        [("link", "sym", "../../outside"), ("link/evil.txt", "file", b"x")],
        [("abs", "sym", str(tmp_path / "outside"))],
    )):
        bad = tmp_path / f"bad{i}.tar.xz"
        _tar(bad, members)
        with pytest.raises((tarfile.TarError, ValueError)):
            ft.install(bad, "tar.xz", tmp_path / f"d{i}")
        assert not (tmp_path / "evil.txt").exists()
        assert not (tmp_path / "outside").exists()
        assert not (tmp_path / f"d{i}" / f"bad{i}").exists()


def test_load_paths_missing(tmp_path):
    with pytest.raises(FileNotFoundError):
        ft.load_paths(tmp_path)


def test_probe_duration_placeholder_without_paths(tmp_path):
    reg = projects_registry(tmp_path / "data", tmp_path / "lib")
    # nothing installed -> ffprobe not configured
    src = tmp_path / "s.mkv"
    src.write_bytes(b"abc")
    with pytest.raises(NotImplementedError, match="ffprobe not configured"):
        reg["projects.import"](str(src), "2026-11-27")


# ---- real-binary tests -------------------------------------------------
_D = os.environ.get("JUMUAH_FFMPEG_DIR")
real = pytest.mark.skipif(not _D, reason="JUMUAH_FFMPEG_DIR not set")


@pytest.fixture
def bins():
    d = Path(_D)
    return d / f"ffmpeg{EXE}", d / f"ffprobe{EXE}"


@real
def test_libx264_detected(bins):
    enc = ft.detect_encoders(bins[0])
    assert set(enc) == {"h264_videotoolbox", "h264_nvenc", "h264_qsv", "libx264"}
    assert all(isinstance(v, bool) for v in enc.values())
    assert enc["libx264"] is True
    print("encoders:", enc)


@real
def test_unknown_encoder_false(bins):
    assert ft.probe_encoder(bins[0], "no_such_encoder") is False


@real
def test_ffprobe_duration(bins, tmp_path):
    d = tmp_path / "a b é"
    d.mkdir()
    clip = d / "clip é.mp4"
    subprocess.run(
        [str(bins[0]), "-nostdin", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i",
         "testsrc=size=320x240:rate=25", "-t", "3", "-pix_fmt", "yuv420p", "-c:v", "libx264",
         str(clip)], check=True, timeout=60, creationflags=NOWIN)
    assert abs(ft.ffprobe_duration(bins[1], clip) - 3) < 0.1


@real
def test_filters_present(bins):
    r = ft.has_filters(bins[0], ["loudnorm", "subtitles", "no_such_filter"])
    assert r["loudnorm"] is True and r["no_such_filter"] is False
    assert isinstance(r["subtitles"], bool)


@real
def test_rpc_capabilities_and_real_probe(bins, tmp_path):
    data = tmp_path / "data"
    ft.install_existing(bins[0], bins[1], data / "ffmpeg")
    reg = ffmpeg_registry(data)
    caps = reg["ffmpeg.capabilities"]()
    assert caps["encoders"]["libx264"] is True and "loudnorm" in caps["filters"]
    assert abs(projects_probe(data, bins, tmp_path) - 3) < 0.1


def projects_probe(data, bins, tmp_path):
    from jumuah_engine.methods import make_probe
    clip = tmp_path / "c.mp4"
    subprocess.run(
        [str(bins[0]), "-nostdin", "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i",
         "testsrc=size=320x240:rate=25", "-t", "3", "-pix_fmt", "yuv420p", "-c:v", "libx264",
         str(clip)], check=True, timeout=60, creationflags=NOWIN)
    return make_probe(data)(clip)
