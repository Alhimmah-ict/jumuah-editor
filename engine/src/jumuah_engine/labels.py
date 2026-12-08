"""Event-based ground-truth labels (spec section 10).

A label holds four event times (seconds from the source start), never cuts. The 20 most
recent Fridays are the heldout split and are always labelled blind: no proposal is ever
shown for them.
"""

from __future__ import annotations

import json
import math
import os
import re
import threading
import uuid
from collections.abc import Iterable
from datetime import UTC, datetime
from itertools import pairwise
from pathlib import Path
from typing import TYPE_CHECKING, Any

if TYPE_CHECKING:
    from .projects import Library

EVENTS = ("open_first_word", "seated", "stand_start", "dua_last_word")
VARIANTS = ("standard", "guest_single_language", "dutch_first", "no_jalsa", "late_start")
MODES = ("blind", "prefilled")
SPLITS = ("heldout", "dev")
HELDOUT_N = 20

# Events a variant may leave null. no_jalsa has no sitting, so the middle two are absent.
_NULLABLE: dict[str, frozenset[str]] = {
    "standard": frozenset(),
    "dutch_first": frozenset(),
    "guest_single_language": frozenset({"seated", "stand_start"}),
    "no_jalsa": frozenset({"seated", "stand_start"}),
    "late_start": frozenset({"open_first_word"}),
}

_FRIDAY = re.compile(r"\d{4}-\d{2}-\d{2}")


def _check_friday(friday: Any) -> str:
    if not isinstance(friday, str) or not _FRIDAY.fullmatch(friday):
        raise ValueError(f"friday must be YYYY-MM-DD: {friday!r}")
    return friday


def validate(label: dict[str, Any]) -> None:
    """Raise ValueError unless `label` is a well-formed, internally consistent label."""
    _check_friday(label.get("friday"))
    for key in ("project_id", "source", "labeller", "labelled_at"):
        if not isinstance(label.get(key), str) or not label[key]:
            raise ValueError(f"{key} must be a non-empty string")
    if label.get("mode") not in MODES:
        raise ValueError(f"mode must be one of {MODES}")
    if label.get("split") not in SPLITS:
        raise ValueError(f"split must be one of {SPLITS}")
    if label.get("variant") not in VARIANTS:
        raise ValueError(f"variant must be one of {VARIANTS}")
    if label["split"] == "heldout" and label["mode"] != "blind":
        raise ValueError("heldout labels must be blind")
    events = label.get("events")
    if not isinstance(events, dict) or set(events) != set(EVENTS):
        raise ValueError(f"events must have exactly the keys {EVENTS}")
    nullable = _NULLABLE[label["variant"]]
    present: list[tuple[str, float]] = []
    for name in EVENTS:
        v = events[name]
        if v is None:
            if name not in nullable:
                raise ValueError(f"{name} is required for variant {label['variant']}")
            continue
        if isinstance(v, bool) or not isinstance(v, int | float) or not math.isfinite(v) or v < 0:
            raise ValueError(f"{name} must be a non-negative number of seconds")
        present.append((name, float(v)))
    for (a, x), (b, y) in pairwise(present):
        if not x < y:
            raise ValueError(f"events out of order: {a} ({x}) must come before {b} ({y})")


def assign_splits(fridays: Iterable[str], heldout_n: int = HELDOUT_N) -> dict[str, str]:
    """The most recent `heldout_n` distinct Fridays are heldout, the rest dev."""
    ordered = sorted({_check_friday(f) for f in fridays})
    cut = len(ordered) - heldout_n
    return {f: ("heldout" if i >= cut else "dev") for i, f in enumerate(ordered)}


class LabelStore:
    """One JSON file per Friday, written atomically."""

    def __init__(self, directory: str | Path):
        self.dir = Path(directory)
        self._lock = threading.Lock()

    def _path(self, friday: str) -> Path:
        return self.dir / f"{_check_friday(friday)}.json"

    def save(self, label: dict[str, Any]) -> None:
        validate(label)
        path = self._path(label["friday"])
        with self._lock:
            self.dir.mkdir(parents=True, exist_ok=True)
            tmp = path.with_name(f"{path.name}.{uuid.uuid4().hex}.tmp")
            try:
                tmp.write_text(json.dumps(label, ensure_ascii=False, indent=2), encoding="utf-8")
                os.replace(tmp, path)
            finally:
                tmp.unlink(missing_ok=True)

    def get(self, friday: str) -> dict[str, Any] | None:
        path = self._path(friday)
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except FileNotFoundError:
            return None

    def list(self) -> list[dict[str, Any]]:
        if not self.dir.is_dir():
            return []
        out = []
        for p in sorted(self.dir.glob("*.json")):
            if _FRIDAY.fullmatch(p.stem):
                out.append(json.loads(p.read_text(encoding="utf-8")))
        return out

    def export(self, dest: str | Path) -> int:
        """Copy every label into `dest` (atomically per file). Returns how many."""
        dest = Path(dest)
        dest.mkdir(parents=True, exist_ok=True)
        n = 0
        for label in self.list():
            target = dest / f"{label['friday']}.json"
            tmp = target.with_name(f"{target.name}.{uuid.uuid4().hex}.tmp")
            try:
                tmp.write_text(json.dumps(label, ensure_ascii=False, indent=2), encoding="utf-8")
                os.replace(tmp, target)
            finally:
                tmp.unlink(missing_ok=True)
            n += 1
        return n


class LabelService:
    """Label operations keyed by project id; splits are derived from the library."""

    def __init__(self, store: LabelStore, get_lib: Any):
        self.store = store
        self._get_lib = get_lib

    def _lib(self) -> Library:
        return self._get_lib()

    def _split(self, friday: str) -> str:
        fridays = [p.friday_date for p in self._lib().list()]
        return assign_splits(fridays).get(friday, "dev")

    def get(self, project_id: str) -> dict[str, Any]:
        proj = self._lib().get(project_id)
        split = self._split(proj.friday_date)
        label = self.store.get(proj.friday_date)
        if label is not None:
            label["split"] = split  # splits move as new Fridays arrive
        # Stage 0 has no detector, so there is never a proposal. Heldout is blind by rule.
        return {"friday": proj.friday_date, "split": split, "label": label, "proposal": None}

    def save(self, project_id: str, variant: str, events: dict[str, Any], labeller: str,
             mode: str = "blind") -> dict[str, Any]:
        proj = self._lib().get(project_id)
        split = self._split(proj.friday_date)
        label = {
            "friday": proj.friday_date, "project_id": project_id,
            "source": f"obs:{proj.content_key}",
            "mode": "blind" if split == "heldout" else mode,
            "split": split, "variant": variant,
            "events": events,
            "labeller": labeller,
            "labelled_at": datetime.now(UTC).isoformat(timespec="seconds"),
        }
        self.store.save(label)
        return {"label": label}

    def list(self) -> list[dict[str, Any]]:
        splits = assign_splits(p.friday_date for p in self._lib().list())
        return [{"friday": x["friday"], "project_id": x["project_id"],
                 "split": splits.get(x["friday"], "dev"), "mode": x["mode"],
                 "variant": x["variant"], "labelled_at": x["labelled_at"]}
                for x in self.store.list()]

    def export(self, dest: str) -> dict[str, int]:
        if not isinstance(dest, str) or not dest:
            raise ValueError("dest must be a non-empty path")
        return {"exported": self.store.export(dest)}
