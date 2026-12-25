"""Quiz score log (bot/data/quiz_scores.json), committed back by Actions.

Entries: {id, user_id, quiz_id, correct, ts}
Written by bot/quiz_job.py (dispatched from the Worker on each quiz
answer); read by the Worker for /mystats and by weekly.py.
"""
from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Optional

DEFAULT_PATH = Path(__file__).resolve().parent / "data" / "quiz_scores.json"


def load(path: Path = DEFAULT_PATH) -> List[Dict]:
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
        return data.get("entries", []) if isinstance(data, dict) else list(data)
    except Exception:
        return []


def save(entries: List[Dict], path: Path = DEFAULT_PATH) -> Path:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"entries": entries}, ensure_ascii=False, indent=1),
                    encoding="utf-8")
    return path


def make_entry(user_id: str, quiz_id: str, correct: bool,
               ts: Optional[str] = None) -> Dict:
    return {
        "id": uuid.uuid4().hex[:12],
        "user_id": user_id or None,
        "quiz_id": quiz_id,
        "correct": bool(correct),
        "ts": ts or datetime.now(timezone.utc).isoformat(timespec="seconds"),
    }


def record(user_id: str, quiz_id: str, correct: bool,
           path: Path = DEFAULT_PATH) -> Dict:
    entry = make_entry(user_id, quiz_id, correct)
    save(load(path) + [entry], path)
    return entry


def summarize(entries: List[Dict], user_id: Optional[str] = None) -> Dict:
    rows = [e for e in entries
            if user_id is None or e.get("user_id") == user_id]
    correct = sum(1 for e in rows if e.get("correct"))
    return {"answered": len(rows), "correct": correct,
            "rate": round(correct / len(rows), 3) if rows else None}
