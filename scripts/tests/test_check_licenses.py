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


def test_rejects_gpl_model():
    assert check([e(spdx="GPL-3.0-or-later")], "model")


def test_allows_gpl_ffmpeg():
    assert check([e(spdx="GPL-3.0-or-later", kind="ffmpeg", archive="zip")], "ffmpeg") == []


def test_requires_sha256_and_license_source():
    assert check([e(sha256="abc")], "model")
    d = dict(GOOD); del d["license_source"]
    assert check([d], "model")
    assert check([e(license_source="")], "model")
