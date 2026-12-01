import hashlib
import os
from pathlib import Path

import pytest

from jumuah_engine.projects import Library, content_key


def fake_probe(_path: Path) -> float:
    return 3600.04


def make_lib(tmp_path, root_name="library"):
    return Library(tmp_path / root_name, tmp_path / "projects.db", fake_probe)


def make_source(tmp_path, name="rec.mkv", data=b"abc" * 1000):
    p = tmp_path / "obs" / name
    p.parent.mkdir(exist_ok=True)
    p.write_bytes(data)
    return p


def sha(p: Path) -> str:
    return hashlib.sha256(p.read_bytes()).hexdigest()


def test_content_key_format(tmp_path):
    src = make_source(tmp_path, data=b"x" * (2 * 1024 * 1024))
    expected = hashlib.sha256(b"x" * (1024 * 1024)).hexdigest() + ":3600.0"
    assert content_key(src, 3600.04) == expected


def test_create_never_touches_original(tmp_path):
    src = make_source(tmp_path)
    os.utime(src, (1_000_000_000, 1_000_000_000))
    before = (src.stat().st_mtime_ns, sha(src))
    lib = make_lib(tmp_path)
    proj = lib.create_from_source(src, "2026-12-04")
    assert (src.stat().st_mtime_ns, sha(src)) == before
    assert src.exists()
    assert len(proj.project_id) == 32 and str(tmp_path) not in proj.project_id


def test_source_registered_as_artifact(tmp_path):
    src = make_source(tmp_path)
    lib = make_lib(tmp_path)
    proj = lib.create_from_source(src, "2026-12-04")
    arts = lib.get(proj.project_id).artifacts
    assert [a["kind"] for a in arts] == ["source"]
    assert lib.resolve(proj.project_id, arts[0]["artifact_id"]) == src.resolve()
    meta = (tmp_path / "library" / "2026-12-04" / "source.json").read_text("utf-8")
    assert '"content_key"' in meta and '"added_at"' in meta and '"duration_s"' in meta


def test_duplicate_detected_by_content_key(tmp_path):
    src = make_source(tmp_path)
    lib = make_lib(tmp_path)
    proj = lib.create_from_source(src, "2026-12-04")
    key = content_key(src, fake_probe(src))
    dup = lib.find_duplicate(key)
    assert dup is not None and dup.project_id == proj.project_id
    assert lib.find_duplicate("nope:1.0") is None


def test_second_recording_same_friday_gets_suffix(tmp_path):
    lib = make_lib(tmp_path)
    a = lib.create_from_source(make_source(tmp_path, "a.mkv", b"a" * 100), "2026-12-04")
    b = lib.create_from_source(make_source(tmp_path, "b.mkv", b"b" * 100), "2026-12-04")
    c = lib.create_from_source(make_source(tmp_path, "c.mkv", b"c" * 100), "2026-12-04")
    assert a.dir.name == "2026-12-04"
    assert b.dir.name == "2026-12-04-2"
    assert c.dir.name == "2026-12-04-3"
    assert len({a.project_id, b.project_id, c.project_id}) == 3
    assert len(lib.list()) == 3


def test_add_artifact_rejects_escape(tmp_path):
    lib = make_lib(tmp_path)
    proj = lib.create_from_source(make_source(tmp_path), "2026-12-04")
    for bad in ("../x", "a/../../x", "/abs/x", r"C:\x", r"a\..\..\x", ""):
        with pytest.raises(ValueError):
            lib.add_artifact(proj.project_id, "audio", bad)
    with pytest.raises(ValueError):
        lib.add_artifact(proj.project_id, "source", "x.wav")
    aid = lib.add_artifact(proj.project_id, "audio", "work/audio.wav")
    assert lib.resolve(proj.project_id, aid) == (proj.dir / "work" / "audio.wav").resolve()


def test_resolve_unknown_ids(tmp_path):
    lib = make_lib(tmp_path)
    proj = lib.create_from_source(make_source(tmp_path), "2026-12-04")
    with pytest.raises(KeyError):
        lib.resolve(proj.project_id, "nope")
    with pytest.raises(KeyError):
        lib.get("nope")


def test_bad_friday_date_rejected(tmp_path):
    lib = make_lib(tmp_path)
    with pytest.raises(ValueError):
        lib.create_from_source(make_source(tmp_path), "../../evil")


def test_paths_with_spaces_and_unicode(tmp_path):
    lib = make_lib(tmp_path, "Jumuah Editor é")
    src = make_source(tmp_path, "2026-12-05 13-01-22 é.mkv")
    proj = lib.create_from_source(src, "2026-12-05")
    assert proj.dir.parent.name == "Jumuah Editor é"
    aid = lib.add_artifact(proj.project_id, "clip", "clips/é clip.mp4")
    assert lib.resolve(proj.project_id, aid).name == "é clip.mp4"
    sid = lib.get(proj.project_id).artifacts[0]["artifact_id"]
    assert lib.resolve(proj.project_id, sid).name == "2026-12-05 13-01-22 é.mkv"
    # persists across reopen
    lib2 = Library(tmp_path / "Jumuah Editor é", tmp_path / "projects.db", fake_probe)
    assert [p.project_id for p in lib2.list()] == [proj.project_id]


def test_rpc_methods(tmp_path):
    from jumuah_engine.methods import projects_registry

    reg = projects_registry(data_dir=tmp_path, library_dir=tmp_path / "lib", probe=fake_probe)
    src = make_source(tmp_path)
    r = reg["projects.import"](str(src), "2026-12-04")
    assert r["duplicate"] is False
    pid = r["project"]["project_id"]
    again = reg["projects.import"](str(src), "2026-12-04")
    assert again["duplicate"] is True and again["project"]["project_id"] == pid
    assert len(reg["projects.list"]()) == 1
    got = reg["projects.get"](pid)
    out = reg["artifacts.resolve"](pid, got["artifacts"][0]["artifact_id"])
    assert out == {"path": str(src.resolve())}


def test_rpc_default_probe_not_configured(tmp_path):
    from jumuah_engine.methods import projects_registry

    reg = projects_registry(data_dir=tmp_path, library_dir=tmp_path / "lib")
    with pytest.raises(NotImplementedError, match="ffprobe not configured"):
        reg["projects.import"](str(make_source(tmp_path)), "2026-12-04")


def test_failed_second_insert_rolls_back_everything(tmp_path):
    lib = make_lib(tmp_path)
    lib._db.execute(
        "CREATE TRIGGER boom BEFORE INSERT ON artifacts "
        "BEGIN SELECT RAISE(ABORT, 'boom'); END")
    lib._db.commit()
    with pytest.raises(Exception, match="boom"):
        lib.create_from_source(make_source(tmp_path), "2026-12-04")
    lib._db.commit()  # a later commit must not resurrect anything
    assert lib.list() == []
    assert not (tmp_path / "library" / "2026-12-04").exists()


def test_weekdate_format_rejected(tmp_path):
    lib = make_lib(tmp_path)
    for bad in ("2026-W49-5", "20261204", "2026-12-4"):
        with pytest.raises(ValueError):
            lib.create_from_source(make_source(tmp_path), bad)


def test_more_escapes_rejected(tmp_path):
    lib = make_lib(tmp_path)
    proj = lib.create_from_source(make_source(tmp_path), "2026-12-04")
    for bad in (r"\\srv\share\x", "C:x", "//srv/share/x"):
        with pytest.raises(ValueError):
            lib.add_artifact(proj.project_id, "audio", bad)


def test_symlink_escape_rejected(tmp_path):
    lib = make_lib(tmp_path)
    proj = lib.create_from_source(make_source(tmp_path), "2026-12-04")
    outside = tmp_path / "outside"
    outside.mkdir()
    try:
        os.symlink(outside, proj.dir / "link", target_is_directory=True)
    except (OSError, NotImplementedError):
        pytest.skip("symlinks not available")
    with pytest.raises(ValueError):
        lib.add_artifact(proj.project_id, "audio", "link/x.wav")


def test_import_source_probes_once_and_dedupes(tmp_path):
    calls = []
    lib = Library(tmp_path / "lib", tmp_path / "p.db",
                  lambda p: calls.append(p) or 10.0)
    src = make_source(tmp_path)
    p1, d1 = lib.import_source(src, "2026-12-04")
    p2, d2 = lib.import_source(src, "2026-12-04")
    assert (d1, d2) == (False, True) and p1.project_id == p2.project_id
    assert len(calls) == 2  # one probe per import call
