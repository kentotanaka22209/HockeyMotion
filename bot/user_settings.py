"""Per-user settings (bot/data/user_settings.json), committed back by Actions.

Shape: {"users": {"<discord_user_id>": {"leaderboard_opt_out": bool,
"updated_at": iso8601}}}

Written by bot/user_data_job.py (dispatched from the /mystats buttons);
read by the Worker for /leaderboard + /mystats and by weekly.py.
Default (no entry) is leaderboard_opt_out=False, i.e. listed.
"""
from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict

DEFAULT_PATH = Path(__file__).resolve().parent / "data" / "user_settings.json"


def load(path: Path = DEFAULT_PATH) -> Dict:
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
        if isinstance(data, dict) and isinstance(data.get("users"), dict):
            return data
    except Exception:
        pass
    return {"users": {}}


def save(settings: Dict, path: Path = DEFAULT_PATH) -> Path:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(settings, ensure_ascii=False, indent=1),
                    encoding="utf-8")
    return path


def is_opted_out(settings: Dict, user_id: str) -> bool:
    entry = (settings.get("users") or {}).get(str(user_id)) or {}
    return bool(entry.get("leaderboard_opt_out"))


def opted_out_ids(settings: Dict) -> set:
    return {uid for uid, entry in (settings.get("users") or {}).items()
            if isinstance(entry, dict) and entry.get("leaderboard_opt_out")}


def set_opt_out(settings: Dict, user_id: str, opt_out: bool) -> Dict:
    """Set (idempotent) the leaderboard opt-out flag for one user."""
    users = settings.setdefault("users", {})
    entry = dict(users.get(str(user_id)) or {})
    entry["leaderboard_opt_out"] = bool(opt_out)
    entry["updated_at"] = datetime.now(timezone.utc).isoformat(
        timespec="seconds")
    users[str(user_id)] = entry
    return settings


def remove_user(settings: Dict, user_id: str) -> bool:
    """Drop a user's settings entry. Returns True if one existed."""
    return (settings.get("users") or {}).pop(str(user_id), None) is not None
