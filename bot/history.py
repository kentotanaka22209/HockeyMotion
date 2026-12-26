"""JSON history (bot/data/history.json), committed back by GitHub Actions.

Entries: {ts, technique, overall, axes, summary, message_url}
The Worker reads this file via GitHub raw for /pb; weekly.py graphs it.
"""
from __future__ import annotations

import json
import math
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Optional

DEFAULT_PATH = Path(__file__).resolve().parent / "data" / "history.json"


LEGACY_PATH = Path(__file__).resolve().parent / "history.json"


def load(path: Path = DEFAULT_PATH) -> List[Dict]:
    # Migration fallback: pre-2026-12-25 history lived at bot/history.json.
    if Path(path) == DEFAULT_PATH and not Path(path).exists() \
            and LEGACY_PATH.exists():
        path = LEGACY_PATH
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
        rows = data.get("entries", []) if isinstance(data, dict) else list(data)
    except Exception:
        return []
    # Drop malformed rows (hand-edited / partial writes) instead of
    # crashing weekly/pb on a missing ts/technique/overall.
    out = []
    for e in rows if isinstance(rows, list) else []:
        if not isinstance(e, dict):
            continue
        if not e.get("ts") or not e.get("technique"):
            continue
        if isinstance(e.get("overall"), bool):
            continue
        try:
            overall = float(e["overall"])
        except (KeyError, TypeError, ValueError):
            continue
        if not math.isfinite(overall) or not 0 <= overall <= 100:
            continue
        axes = e.get("axes") if isinstance(e.get("axes"), dict) else {}
        clean_axes = {}
        for k, v in axes.items():
            if isinstance(v, bool):
                continue
            try:
                fv = float(v)
            except (TypeError, ValueError):
                continue
            if math.isfinite(fv):
                clean_axes[str(k)] = max(0.0, min(100.0, fv))
        e = {**e, "overall": int(overall) if overall == int(overall) else overall,
             "axes": clean_axes, "tags": parse_tags(e.get("tags")),
             # Legacy/unknown tier = standard (pre-上位版 records).
             "tier": "pro" if e.get("tier") == "pro" else "standard"}
        out.append(e)
    return out


def save(entries: List[Dict], path: Path = DEFAULT_PATH) -> Path:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"entries": entries}, ensure_ascii=False, indent=1),
                    encoding="utf-8")
    return path


def parse_tags(raw) -> List[str]:
    """Normalize user tags: split on comma/space/#, cap 8 tags x 24 chars,
    strip mention/markdown chars so tags can never ping or break embeds."""
    if isinstance(raw, (list, tuple)):
        parts = [str(x) for x in raw]
    else:
        parts = str(raw or "").replace("#", " ").replace(",", " ").split()
    out = []
    for p in parts:
        t = "".join(c for c in p.strip() if c not in "<>@`[]()|\\*_~").lower()[:24]
        if t and t not in out:
            out.append(t)
        if len(out) >= 8:
            break
    return out


def make_entry(doc: Dict, message_url: Optional[str] = None,
               user_id: Optional[str] = None,
               source: Optional[Dict] = None,
               tags=None) -> Dict:
    return {
        "id": uuid.uuid4().hex[:12],
        "genre": doc["meta"].get("genre", "auto"),
        "ts": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "technique": doc["meta"]["technique"],
        "overall": doc["scores"]["overall"],
        "axes": doc["scores"]["axes"],
        "summary": {k: doc["summary"].get(k) for k in
                    ("look_up_ratio", "avg_knee_angle", "dribble_hz",
                     "weight_transfer_vel", "quick_release_ms")},
        # Shooting-mode metrics (None for non-shooting analyses).
        "shooting": doc.get("shooting"),
        # Analysis tier actually used (standard/pro; legacy = standard).
        "tier": "pro" if doc["meta"].get("tier") == "pro" else "standard",
        # Comparison target actually used (auto/template/custom).
        "pro_mode": (doc.get("comparison") or {}).get("pro_mode"),
        "pro_id": (doc.get("comparison") or {}).get("pro_id"),
        "pro_label": (doc.get("comparison") or {}).get("pro_label"),
        # Capture reliability: low-grade scores stay in personal
        # history but are excluded from the shared leaderboard.
        "reliability": (doc["meta"].get("reliability") or {}).get("grade"),
        "detection_rate": doc["meta"].get("detection_rate"),
        "message_url": message_url,
        "user_id": user_id or None,
        # Source clip info so the 🔁 L/R mirror button can re-analyze.
        # Discord CDN URLs expire after a while; re-analysis may then fail
        # and the user re-uploads.
        "source": source or None,
        "tags": parse_tags(tags),
    }


def best(entries: List[Dict], technique: str,
         user_id: Optional[str] = None) -> Optional[Dict]:
    """Best entry for a technique. With user_id, only that user's own
    records count (personal best must not be another user's score);
    entries without user_id are legacy and excluded then."""
    rows = [e for e in entries if e["technique"] == technique
            and (user_id is None or e.get("user_id") == user_id)]
    return max(rows, key=lambda e: e["overall"]) if rows else None


def top(entries: List[Dict], technique: Optional[str] = None,
        limit: int = 5) -> List[Dict]:
    rows = [e for e in entries if technique is None or e["technique"] == technique]
    return sorted(rows, key=lambda e: e["overall"], reverse=True)[:limit]
