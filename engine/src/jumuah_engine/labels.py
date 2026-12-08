"""Event-based ground-truth labels (spec section 10).

A label holds four event times (seconds from the source start), never cuts. The 20 most
recent Fridays are the heldout split and are always labelled blind: no proposal is ever
shown for them. Label files are keyed by the project folder name (<friday>.json for the
first recording of a Friday, <friday>-2.json for the second, ...); the label's `friday`
field stays the date, and splits are per date.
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

from .rpc import log

if TYPE_CHECKING:
    from .projects import Library

EVENTS = ("open_first_word", "seated", "stand_start", "dua_last_word")
VARIANTS = ("standard", "guest_single_language", "dutch_first", "no_jalsa", "late_start")
MODES = ("blind", "prefilled")
SPLITS = ("heldout", "dev")
HELDOUT_N = 20

# Events a variant may leave null. The brief specifies only standard, guest_single_language
# and late_start. The dutch_first (all four required) and no_jalsa (no sitting, so the middle
# two are absent) rules are an INTERPRETATION and should be confirmed with the owner.
_NULLABLE: dict[str, frozenset[str]] = {
    "standard": frozenset(),
    "dutch_first": frozenset(),
    "guest_single_language": frozenset({"seated", "stand_start"}),
    "no_jalsa": frozenset({"seated", "stand_start"}),
    "late_start": frozenset({"open_first_word"}),
}

_FRIDAY = re.compile(r"\d{4}-\d{2}-\d{2}")
# A label file is named after its project folder: <friday> or <friday>-<n>.
_KEY = re.compile(r"\d{4}-\d{2}-\d{2}(-\d+)?")


def _check_friday(friday: Any) -> str:
    if not isinstance(friday, str) or not _FRIDAY.fullmatch(friday):
        raise ValueError(f"friday must be YYYY-MM-DD: {friday!r}")
    return friday


def _check_key(key: Any) -> str:
    if not isinstance(key, str) or not _KEY.fullmatch(key):
        raise ValueError(f"bad label key: {key!r}")
    return key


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


def _write_atomic(path: Path, label: dict[str, Any]) -> None:
    tmp = path.with_name(f"{path.name}.{uuid.uuid4().hex}.tmp")
    try:
        tmp.write_text(json.dumps(label, ensure_ascii=False, indent=2), encoding="utf-8")
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)


class LabelStore:
    """One JSON file per project folder, written atomically."""

    def __init__(self, directory: str | Path):
        self.dir = Path(directory)
        self._lock = threading.Lock()
        self.corrupt: list[str] = []  # file names skipped by the last entries() call

    def _path(self, key: str) -> Path:
        return self.dir / f"{_check_key(key)}.json"

    def save(self, label: dict[str, Any], key: str | None = None) -> None:
        validate(label)
        path = self._path(key if key is not None else label["friday"])
        with self._lock:
            self.dir.mkdir(parents=True, exist_ok=True)
            _write_atomic(path, label)

    def get(self, key: str) -> dict[str, Any] | None:
        try:
            return json.loads(self._path(key).read_text(encoding="utf-8"))
        except FileNotFoundError:
            return None

    def entries(self) -> list[tuple[str, dict[str, Any]]]:
        """(key, label) for every readable label. Corrupt files are skipped, logged and
        remembered in `self.corrupt`; they never raise."""
        corrupt: list[str] = []
        out: list[tuple[str, dict[str, Any]]] = []
        if self.dir.is_dir():
            for p in sorted(self.dir.glob("*.json")):
                if not _KEY.fullmatch(p.stem):
                    continue
                try:
                    data = json.loads(p.read_text(encoding="utf-8"))
                except (ValueError, OSError):
                    data = None
                if isinstance(data, dict):
                    out.append((p.stem, data))
                else:
                    corrupt.append(p.name)
                    log(f"labels: skipping unreadable label file {p.name}")
        self.corrupt = corrupt
        return out

    def list(self) -> list[dict[str, Any]]:
        return [label for _, label in self.entries()]

    def export(self, dest: str | Path,
               items: list[tuple[str, dict[str, Any]]] | None = None) -> int:
        """Write labels into `dest` as <key>.json (atomically per file). Returns how many."""
        dest = Path(dest)
        dest.mkdir(parents=True, exist_ok=True)
        n = 0
        for key, label in self.entries() if items is None else items:
            _write_atomic(dest / f"{_check_key(key)}.json", label)
            n += 1
        return n


class LabelService:
    """Label operations keyed by project id; splits are derived from the library."""

    def __init__(self, store: LabelStore, get_lib: Any):
        self.store = store
        self._get_lib = get_lib

    def _lib(self) -> Library:
        return self._get_lib()

    def _splits(self) -> dict[str, str]:
        return assign_splits(p.friday_date for p in self._lib().list())

    @staticmethod
    def _normalise(label: dict[str, Any], splits: dict[str, str]) -> dict[str, Any]:
        """Splits move as new Fridays arrive, and heldout implies blind, whatever is on disk."""
        out = dict(label)
        out["split"] = splits.get(out.get("friday", ""), "dev")
        if out["split"] == "heldout":
            out["mode"] = "blind"
        return out

    def get(self, project_id: str) -> dict[str, Any]:
        proj = self._lib().get(project_id)
        split = self._splits().get(proj.friday_date, "dev")
        label = self.store.get(proj.dir.name)
        if label is not None:
            if label.get("project_id") != project_id:
                raise ValueError(
                    f"label file {proj.dir.name}.json belongs to a different project; refusing it")
            label = self._normalise(label, {proj.friday_date: split})
        # Stage 0 has no detector, so there is no proposal source yet. Heldout never has one.
        proposal = None
        if split != "heldout":
            proposal = self._proposal(project_id)
        return {"friday": proj.friday_date, "split": split, "label": label,
                "proposal": proposal}

    @staticmethod
    def _proposal(_project_id: str) -> dict[str, Any] | None:
        return None  # Stage 1 plugs the detector in here; heldout never reaches this call

    def save(self, project_id: str, variant: str, events: dict[str, Any], labeller: str,
             mode: str = "blind") -> dict[str, Any]:
        proj = self._lib().get(project_id)
        split = self._splits().get(proj.friday_date, "dev")
        existing = self.store.get(proj.dir.name)
        if existing is not None and existing.get("project_id") != project_id:
            raise ValueError(
                f"label file {proj.dir.name}.json belongs to a different project; refusing it")
        label = {
            "friday": proj.friday_date, "project_id": project_id,
            "source": f"obs:{proj.content_key}",
            "mode": "blind" if split == "heldout" else mode,
            "split": split, "variant": variant,
            "events": events,
            "labeller": labeller,
            "labelled_at": datetime.now(UTC).isoformat(timespec="seconds"),
        }
        self.store.save(label, proj.dir.name)
        return {"label": label}

    def list(self) -> list[dict[str, Any]]:
        splits = self._splits()
        out = []
        for _, x in self.store.entries():
            n = self._normalise(x, splits)
            out.append({"friday": n["friday"], "project_id": n["project_id"],
                        "split": n["split"], "mode": n["mode"],
                        "variant": n["variant"], "labelled_at": n["labelled_at"]})
        return out

    def export(self, dest: str) -> dict[str, int]:
        """Takes a path from main (dev builds only): an exception, with projects.import,
        to the rule that engine RPC takes IDs, never raw paths."""
        if not isinstance(dest, str) or not dest:
            raise ValueError("dest must be a non-empty path")
        splits = self._splits()
        items = [(k, self._normalise(x, splits)) for k, x in self.store.entries()]
        return {"exported": self.store.export(dest, items)}
