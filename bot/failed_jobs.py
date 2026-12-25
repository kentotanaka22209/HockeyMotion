"""Failed-job log (bot/data/failed_jobs.json), committed back by Actions.

When an analysis job fails (or is gated by the detection-rate check),
run_job records the source clip here and posts an error embed with a
🔁 再試行 button. The Worker looks the entry up by id and re-dispatches
analyze.yml with the same inputs, so the user does not re-upload.

Entries: {id, ts, user_id, command, source:{video_url, filename,
youtube_url, drill, start, end, focus, hand, mirror,
pro_mode, pro_template, pro_video_url, pro_filename}}
Discord CDN URLs expire; a retry after expiry fails again and the user
re-uploads. Only the newest MAX_ENTRIES records are kept.
"""
from __future__ import annotations

import json
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Optional

DEFAULT_PATH = Path(__file__).resolve().parent / "data" / "failed_jobs.json"
MAX_ENTRIES = 50
SOURCE_KEYS = ("video_url", "filename", "youtube_url", "drill",
               "start", "end", "focus", "hand", "mirror",
               "pro_mode", "pro_template", "pro_video_url",
               "pro_filename")


def load(path: Path = DEFAULT_PATH) -> List[Dict]:
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
        return data.get("entries", []) if isinstance(data, dict) else list(data)
    except Exception:
        return []


def save(entries: List[Dict], path: Path = DEFAULT_PATH) -> Path:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"entries": entries[-MAX_ENTRIES:]},
                               ensure_ascii=False, indent=1),
                    encoding="utf-8")
    return path


def make_entry(command: str, source: Dict,
               user_id: Optional[str] = None) -> Dict:
    return {
        "id": uuid.uuid4().hex[:12],
        "ts": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "user_id": user_id or None,
        "command": command or "analyze",
        "source": {k: source.get(k, "") for k in SOURCE_KEYS},
    }


def has_source(source: Optional[Dict]) -> bool:
    """Retry is only possible when the original clip can be re-fetched."""
    return bool(source and (source.get("video_url")
                            or source.get("youtube_url")))


def record(command: str, source: Dict, user_id: Optional[str] = None,
           path: Path = DEFAULT_PATH) -> Dict:
    entry = make_entry(command, source, user_id)
    save(load(path) + [entry], path)
    return entry
