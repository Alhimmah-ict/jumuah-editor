"""Accuracy evaluator: turns labelled events into truth cuts and scores proposals.

Pure stdlib. error = proposal - truth, in seconds. A cut is correct when its error lies
inside the (low, high) tolerance, inclusive.
"""

from __future__ import annotations

import math
import statistics
from collections.abc import Iterable, Mapping
from typing import Any

CUTS = ("p1_start", "p1_end", "p2_start", "p2_end")

TOLERANCES: dict[str, tuple[float, float]] = {
    "p1_start": (-1.5, 0.2),
    "p1_end": (-1.0, 2.0),
    "p2_start": (-2.0, 0.5),
    "p2_end": (-0.5, 2.0),
}

_ROUND = 6  # milliseconds are plenty; absorbs float noise such as 100.2 - 100


def _shift(value: float | None, delta: float) -> float | None:
    return None if value is None else value + delta


def truth_cuts(events: Mapping[str, float | None]) -> dict[str, float | None]:
    """Events (seconds from source start) -> the four cut points. Null stays null."""
    return {
        "p1_start": _shift(events.get("open_first_word"), -1.0),
        "p1_end": events.get("seated"),
        "p2_start": events.get("stand_start"),
        "p2_end": _shift(events.get("dua_last_word"), 1.0),
    }


def _error(proposal: float, truth: float) -> float:
    return round(proposal - truth, _ROUND)


def friday_ok(proposal: Mapping[str, float | None],
              truth: Mapping[str, float | None]) -> dict[str, bool]:
    """Per cut plus "all". A null truth cut is only correct against a null proposal."""
    out: dict[str, bool] = {}
    for cut in CUTS:
        t, p = truth.get(cut), proposal.get(cut)
        if t is None:
            out[cut] = p is None
        elif p is None:
            out[cut] = False
        else:
            lo, hi = TOLERANCES[cut]
            out[cut] = lo <= _error(p, t) <= hi
    out["all"] = all(out[c] for c in CUTS)
    return out


def wilson(k: int, n: int, z: float = 1.96) -> tuple[float, float]:
    """Wilson score interval for k successes in n trials, clamped to [0, 1]."""
    if n <= 0:
        return (0.0, 1.0)
    phat = k / n
    denom = 1 + z * z / n
    centre = (phat + z * z / (2 * n)) / denom
    half = z * math.sqrt(phat * (1 - phat) / n + z * z / (4 * n * n)) / denom
    return (max(0.0, centre - half), min(1.0, centre + half))


def _p95(sorted_vals: list[float]) -> float:
    return sorted_vals[math.ceil(0.95 * len(sorted_vals)) - 1]  # nearest rank


def report(results: Iterable[tuple[Mapping[str, float | None], Mapping[str, float | None]]]
           ) -> dict[str, Any]:
    """`results` is a sequence of (proposal_cuts, truth_cuts), one per Friday."""
    rows = [(p, t, friday_ok(p, t)) for p, t in results]
    n = len(rows)
    keys = (*CUTS, "all")
    ok_counts = {k: sum(1 for _, _, ok in rows if ok[k]) for k in keys}
    abs_err: dict[str, list[float]] = {c: [] for c in CUTS}
    for p, t, _ in rows:
        for c in CUTS:
            if p.get(c) is not None and t.get(c) is not None:
                abs_err[c].append(abs(_error(p[c], t[c])))  # type: ignore[arg-type]
    return {
        "per_cut_accuracy": {c: (ok_counts[c] / n if n else 0.0) for c in CUTS},
        "friday_rate": ok_counts["all"] / n if n else 0.0,
        "wilson": {k: wilson(ok_counts[k], n) for k in keys},
        "median_abs_error": {c: (statistics.median(v) if v else None)
                             for c, v in abs_err.items()},
        "p95_abs_error": {c: (_p95(sorted(v)) if v else None) for c, v in abs_err.items()},
    }
