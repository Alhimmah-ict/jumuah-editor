import json
from pathlib import Path

import pytest

from jumuah_engine import labels
from jumuah_engine.methods import labels_registry, projects_registry

EV = {"open_first_word": 10.0, "seated": 600.0, "stand_start": 700.0, "dua_last_word": 1500.0}


def base(**over):
    d = {"friday": "2026-12-04", "project_id": "p", "source": "obs:k", "mode": "blind",
         "split": "dev", "variant": "standard", "events": dict(EV), "labeller": "owner",
         "labelled_at": "2026-12-05T10:00:00+00:00"}
    d.update(over)
    return d


def test_standard_requires_four_ordered_events():
    labels.validate(base())
    for k in EV:
        bad = dict(EV, **{k: None})
        with pytest.raises(ValueError, match=k):
            labels.validate(base(events=bad))
    with pytest.raises(ValueError, match="order"):
        labels.validate(base(events=dict(EV, seated=800.0)))
    with pytest.raises(ValueError):
        labels.validate(base(events=dict(EV, open_first_word=-1.0)))
    with pytest.raises(ValueError):
        labels.validate(base(events=dict(EV, seated=float("nan"))))
    with pytest.raises(ValueError):
        labels.validate(base(events=dict(EV, seated=True)))


def test_single_language_allows_null_middle_events():
    ev = dict(EV, seated=None, stand_start=None)
    labels.validate(base(variant="guest_single_language", events=ev))
    with pytest.raises(ValueError):
        labels.validate(base(variant="guest_single_language",
                             events=dict(ev, open_first_word=None)))
    with pytest.raises(ValueError):
        labels.validate(base(variant="standard", events=ev))


def test_late_start_allows_null_open():
    labels.validate(base(variant="late_start", events=dict(EV, open_first_word=None)))


def test_unknown_variant_and_keys_rejected():
    with pytest.raises(ValueError):
        labels.validate(base(variant="weird"))
    with pytest.raises(ValueError):
        labels.validate(base(events=dict(EV, extra=1.0)))
    with pytest.raises(ValueError):
        labels.validate(base(mode="maybe"))


def test_heldout_must_be_blind():
    labels.validate(base(split="heldout", mode="blind"))
    with pytest.raises(ValueError, match="blind"):
        labels.validate(base(split="heldout", mode="prefilled"))
    labels.validate(base(split="dev", mode="prefilled"))


def test_latest_20_heldout():
    fridays = [f"2026-{m:02d}-{d:02d}" for m, d in
               [(1, 2), (1, 9), (1, 16), (1, 23), (1, 30), (2, 6), (2, 13), (2, 20), (2, 27),
                (3, 6), (3, 13), (3, 20), (3, 27), (4, 3), (4, 10), (4, 17), (4, 24), (5, 1),
                (5, 8), (5, 15), (5, 22), (5, 29), (6, 5), (6, 12), (6, 19), (6, 26)]]
    s = labels.assign_splits(reversed(fridays))  # order must not matter
    assert sum(1 for v in s.values() if v == "heldout") == 20
    assert all(s[f] == "heldout" for f in fridays[-20:])
    assert all(s[f] == "dev" for f in fridays[:-20])
    assert set(labels.assign_splits(fridays[:5]).values()) == {"heldout"}
    assert labels.assign_splits(["2026-01-02", "2026-01-02"]) == {"2026-01-02": "heldout"}


def test_store_atomic_roundtrip_and_export(tmp_path):
    store = labels.LabelStore(tmp_path / "labels")
    assert store.get("2026-12-04") is None
    store.save(base())
    assert store.get("2026-12-04")["events"] == EV
    assert not list((tmp_path / "labels").glob("*.tmp"))
    assert [x["friday"] for x in store.list()] == ["2026-12-04"]
    out = tmp_path / "eval" / "labels"
    assert store.export(out) == 1
    assert json.loads((out / "2026-12-04.json").read_text("utf-8"))["variant"] == "standard"
    with pytest.raises(ValueError):
        store.get("../x")


# -- RPC ----------------------------------------------------------------
def make_env(tmp_path, n=1):
    def probe(_p):
        return 3600.0

    reg = projects_registry(tmp_path, tmp_path / "lib", probe)
    reg.update(labels_registry(tmp_path, tmp_path / "lib", probe))
    return reg


def import_n(reg, tmp_path, n):
    pids = []
    for i in range(n):
        src = tmp_path / f"rec{i}.mkv"
        src.write_bytes(bytes([i]) * 100)
        r = reg["projects.import"](str(src), f"2026-{1 + i // 4:02d}-{1 + (i % 4) * 7:02d}")
        pids.append(r["project"]["project_id"])
    return pids


def test_projects_get_returns_source_artifact_id(tmp_path):
    reg = make_env(tmp_path)
    (pid,) = import_n(reg, tmp_path, 1)
    arts = reg["projects.get"](pid)["artifacts"]
    assert any(a["kind"] == "source" and len(a["artifact_id"]) == 32 for a in arts)


def test_rpc_get_save_list_and_blind_proposal(tmp_path, monkeypatch):
    monkeypatch.setenv("JUMUAH_DATA_DIR", str(tmp_path))
    reg = make_env(tmp_path)
    pids = import_n(reg, tmp_path, 22)
    def friday(pid):
        return reg["projects.get"](pid)["friday_date"]

    by_friday = sorted(pids, key=friday)
    oldest, newest = by_friday[0], by_friday[-1]

    g = reg["labels.get"](oldest)
    assert g["label"] is None and g["split"] == "dev" and g["proposal"] is None
    assert reg["labels.get"](newest)["split"] == "heldout"

    reg["labels.save"](oldest, "standard", EV, "owner", "prefilled")
    got = reg["labels.get"](oldest)
    assert got["label"]["split"] == "dev" and got["label"]["mode"] == "prefilled"
    assert got["label"]["source"].startswith("obs:")
    assert got["label"]["friday"] == friday(oldest)

    # heldout: mode forced blind even if the caller asks prefilled
    s = reg["labels.save"](newest, "standard", EV, "owner", "prefilled")
    assert s["label"]["split"] == "heldout" and s["label"]["mode"] == "blind"
    assert reg["labels.get"](newest)["proposal"] is None

    with pytest.raises(ValueError):
        reg["labels.save"](oldest, "standard", dict(EV, seated=5000.0), "owner")
    assert {x["friday"] for x in reg["labels.list"]()} == {friday(oldest), friday(newest)}
    assert Path(tmp_path, "labels", f"{friday(oldest)}.json").is_file()


def test_rpc_export_to_dest(tmp_path, monkeypatch):
    monkeypatch.setenv("JUMUAH_DATA_DIR", str(tmp_path))
    reg = make_env(tmp_path)
    (pid,) = import_n(reg, tmp_path, 1)
    reg["labels.save"](pid, "standard", EV, "owner")
    out = tmp_path / "repo" / "eval" / "labels"
    assert reg["labels.export"](str(out)) == {"exported": 1}
    assert len(list(out.glob("*.json"))) == 1
