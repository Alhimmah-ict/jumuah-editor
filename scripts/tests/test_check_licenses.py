from check_licenses import check

GOOD = {
    "name": "m", "url": "https://x/y", "sha256": "a" * 64, "size": 1,
    "spdx": "MIT", "license_source": "https://x/license",
    "platforms": ["linux-x64"], "backend": "any", "kind": "model", "archive": "none",
}


def e(**kw):
    return {**GOOD, **kw}


def test_good_entry_passes():
    assert check([GOOD], "model") == []


def test_rejects_missing_spdx():
    d = dict(GOOD); del d["spdx"]
    assert check([d], "model")
    assert check([e(spdx="")], "model")


def test_rejects_agpl():
    v = check([e(spdx="AGPL-3.0-only")], "model")
    assert any("AGPL" in x for x in v)


def test_rejects_noncommercial():
    v = check([e(spdx="CC-BY-NC-4.0")], "model")
    assert any("non-commercial" in x for x in v)



def test_allows_gpl_ffmpeg():
    assert check([e(spdx="GPL-3.0-or-later", kind="ffmpeg", archive="zip")], "ffmpeg") == []


def test_requires_sha256_and_license_source():
    assert check([e(sha256="abc")], "model")
    d = dict(GOOD); del d["license_source"]
    assert check([d], "model")
    assert check([e(license_source="")], "model")


def test_rejects_gpl_model():
    v = check([e(spdx="GPL-3.0-or-later")], "model")
    assert any("GPL licence not allowed" in x for x in v)


def test_rejects_agpl_ffmpeg():
    v = check([e(spdx="AGPL-3.0-only", kind="ffmpeg", archive="zip")], "ffmpeg")
    assert any("AGPL" in x for x in v)


def test_kind_mismatch_flagged():
    v = check([e(kind="ffmpeg")], "model")
    assert any("does not match" in x for x in v)


def test_register_gpl_in_app_rejected():
    from check_licenses import check_register
    v = check_register([{"name": "x", "spdx": "GPL-3.0-only", "scope": "app"}])
    assert any("GPL" in x for x in v)


def test_register_lgpl_allowed_and_gpl_tool_allowed():
    from check_licenses import check_register
    assert check_register([{"name": "x", "spdx": "LGPL-2.1-only", "scope": "app"}]) == []
    assert check_register([{"name": "y", "spdx": "GPL-3.0-only", "scope": "tool"}]) == []


def test_cli_exit_codes(tmp_path, monkeypatch):
    import json
    import check_licenses as cl
    (tmp_path / "locks").mkdir()
    (tmp_path / "licenses").mkdir()
    (tmp_path / "locks" / "models.lock.json").write_text("[]")
    (tmp_path / "locks" / "ffmpeg.lock.json").write_text("[]")
    (tmp_path / "licenses" / "register.json").write_text("[]")
    monkeypatch.setattr(cl, "ROOT", tmp_path)
    assert cl.main() == 0
    (tmp_path / "locks" / "models.lock.json").write_text(json.dumps([e(spdx="AGPL-3.0-only")]))
    assert cl.main() == 1
