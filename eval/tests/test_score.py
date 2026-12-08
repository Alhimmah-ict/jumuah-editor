import pytest
import score
from pytest import approx


def truth(p1s=100.0, p1e=500.0, p2s=900.0, p2e=1200.0):
    return {"p1_start": p1s, "p1_end": p1e, "p2_start": p2s, "p2_end": p2e}


def test_truth_cuts_offsets():
    cuts = score.truth_cuts(
        {"open_first_word": 101.0, "seated": 500.0, "stand_start": 900.0, "dua_last_word": 1199.0})
    assert cuts == {"p1_start": 100.0, "p1_end": 500.0, "p2_start": 900.0, "p2_end": 1200.0}


def test_truth_cuts_null_events_give_null_cuts():
    cuts = score.truth_cuts(
        {"open_first_word": None, "seated": None, "stand_start": None, "dua_last_word": 10.0})
    assert cuts == {"p1_start": None, "p1_end": None, "p2_start": None, "p2_end": 11.0}


def test_tolerances_verbatim():
    assert score.TOLERANCES == {
        "p1_start": (-1.5, 0.2), "p1_end": (-1.0, 2.0),
        "p2_start": (-2.0, 0.5), "p2_end": (-0.5, 2.0)}


@pytest.mark.parametrize("err,ok", [(-1.5, True), (-1.51, False), (0.2, True), (0.21, False)])
def test_friday_ok_boundaries(err, ok):
    t = truth()
    p = dict(t, p1_start=t["p1_start"] + err)
    res = score.friday_ok(p, t)
    assert res["p1_start"] is ok
    assert res["all"] is ok
    assert res["p1_end"] and res["p2_start"] and res["p2_end"]


def test_friday_ok_null_truth_requires_null_proposal():
    t = truth(p1e=None, p2s=None)
    assert score.friday_ok(dict(t), t)["all"] is True
    p = dict(t, p1_end=500.0)
    res = score.friday_ok(p, t)
    assert res["p1_end"] is False and res["all"] is False
    # a missing proposal for a real truth cut fails
    assert score.friday_ok(dict(truth(), p2_end=None), truth())["p2_end"] is False


def test_wilson_19_of_20():
    assert score.wilson(19, 20) == approx((0.7639, 0.9911), abs=1e-3)


def test_wilson_10_of_10():
    lo, hi = score.wilson(10, 10)
    assert lo == approx(0.7225, abs=1e-3)
    assert hi == approx(1.0)
    assert 0.0 <= lo <= hi <= 1.0


def test_wilson_empty():
    assert score.wilson(0, 0) == (0.0, 1.0)


def test_report_median_p95():
    results = []
    # p1_start errors 0.0 .. -1.9 step 0.1 over 20 fridays (some out of tolerance)
    for i in range(20):
        t = truth()
        p = dict(t, p1_start=t["p1_start"] - i * 0.1)
        results.append((p, t))
    r = score.report(results)
    errs = sorted(i * 0.1 for i in range(20))
    assert r["median_abs_error"]["p1_start"] == approx((errs[9] + errs[10]) / 2)
    assert r["p95_abs_error"]["p1_start"] == approx(errs[18])  # nearest rank: ceil(.95*20)=19th
    assert r["median_abs_error"]["p1_end"] == 0.0
    # tolerance -1.5 inclusive: i = 0..15 pass, 16..19 fail
    assert r["per_cut_accuracy"]["p1_start"] == approx(16 / 20)
    assert r["friday_rate"] == approx(16 / 20)
    assert r["wilson"]["all"] == approx(score.wilson(16, 20))
    assert r["per_cut_accuracy"]["p2_end"] == 1.0


def test_report_empty():
    r = score.report([])
    assert r["friday_rate"] == 0.0
    assert r["median_abs_error"]["p1_start"] is None
