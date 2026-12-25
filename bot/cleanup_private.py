"""Weekly cleanup of stale private analysis channels (2-stage, safe).

Run by .github/workflows/weekly.yml after the summary post.
  DISCORD_TOKEN=... python cleanup_private.py [--dry-run]

Policy (never deletes on first sight):
  - Only channels named ``private-*`` with ``owner:<id>`` in the topic.
  - Idle = no activity for >= 7 days (channel creation or last message,
    both read from Discord snowflake timestamps).
  - Stage 1 (first idle week): post a warning in the channel, DM the
    owner, and stamp ``cleanup-warned:YYYY-MM-DD`` into the topic.
  - Stage 2 (still idle at the next weekly run, >= 7 days after the
    warning): DM the owner again, then delete the channel.
  - Any activity after a warning clears the stamp instead of deleting.
"""
from __future__ import annotations

import argparse
import os
import re
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Dict, Optional

import requests

sys.path.insert(0, str(Path(__file__).resolve().parent))

API = "https://discord.com/api/v10"
GUILD_ID = os.environ.get("DISCORD_GUILD_ID", "1585884257161711710")
IDLE_DAYS = 7
DISCORD_EPOCH_MS = 1420070400000
WARN_RE = re.compile(r"cleanup-warned:(\d{4}-\d{2}-\d{2})")
OWNER_RE = re.compile(r"owner:(\d+)")


def snowflake_time(snowflake: str) -> datetime:
    ms = (int(snowflake) >> 22) + DISCORD_EPOCH_MS
    return datetime.fromtimestamp(ms / 1000, tz=timezone.utc)


def last_activity(channel: Dict) -> datetime:
    created = snowflake_time(str(channel["id"]))
    last_id = channel.get("last_message_id")
    if last_id:
        return max(created, snowflake_time(str(last_id)))
    return created


def decide_action(channel: Dict, now: datetime) -> Optional[str]:
    """Return 'warn', 'delete', 'clear' (drop stale warning), or None."""
    if not str(channel.get("name", "")).startswith("private-"):
        return None
    topic = channel.get("topic") or ""
    if not OWNER_RE.search(topic):
        return None
    idle_since = last_activity(channel)
    idle = now - idle_since >= timedelta(days=IDLE_DAYS)
    m = WARN_RE.search(topic)
    if m:
        warned = datetime.fromisoformat(m.group(1)).replace(
            tzinfo=timezone.utc)
        if idle_since > warned:  # used again after the warning
            return "clear"
        if now - warned >= timedelta(days=IDLE_DAYS):
            return "delete"
        return None  # warned recently; wait for next weekly run
    return "warn" if idle else None


def stamped_topic(topic: str, now: datetime) -> str:
    base = WARN_RE.sub("", topic or "").strip()
    return f"{base} cleanup-warned:{now:%Y-%m-%d}".strip()[:1024]


def cleared_topic(topic: str) -> str:
    return WARN_RE.sub("", topic or "").strip()[:1024]


def _headers() -> Dict[str, str]:
    token = os.environ.get("DISCORD_TOKEN", "").strip()
    if not token:
        raise RuntimeError("DISCORD_TOKEN env is required")
    if not token.lower().startswith("bot "):
        token = f"Bot {token}"
    return {"Authorization": token}


def _api(method: str, path: str, **kw) -> requests.Response:
    resp = requests.request(method, f"{API}{path}", headers=_headers(),
                            timeout=60, **kw)
    if not resp.ok and method != "DELETE":
        raise RuntimeError(f"Discord API {resp.status_code} {method} {path}: "
                           f"{resp.text[:200]}")
    return resp


def dm_owner(owner_id: str, content: str) -> None:
    try:
        chan = _api("POST", "/users/@me/channels",
                    json={"recipient_id": owner_id}).json()
        _api("POST", f"/channels/{chan['id']}/messages",
             json={"content": content[:2000]})
    except Exception as exc:  # DM closed etc.: cleanup still proceeds
        print(f"DM to {owner_id} failed: {exc}", file=sys.stderr)


def run(now: Optional[datetime] = None, dry_run: bool = False) -> Dict:
    now = now or datetime.now(timezone.utc)
    channels = _api("GET", f"/guilds/{GUILD_ID}/channels").json()
    counts = {"warn": 0, "delete": 0, "clear": 0}
    for ch in channels:
        action = decide_action(ch, now)
        if not action:
            continue
        owner = OWNER_RE.search(ch.get("topic") or "").group(1)
        counts[action] += 1
        print(f"{action}: #{ch['name']} ({ch['id']}) owner={owner}")
        if dry_run:
            continue
        if action == "warn":
            msg = (f"<@{owner}> このプライベート解析チャンネルは"
                   f"{IDLE_DAYS}日以上使われていません。"
                   "来週の定期整理でも未使用なら自動削除します。"
                   "残したい場合は何か投稿するか、結果を"
                   "🌐全体に共有 / 📩DMに送る で保存してください。")
            _api("POST", f"/channels/{ch['id']}/messages",
                 json={"content": msg})
            dm_owner(owner, f"⚠️ #{ch['name']} は{IDLE_DAYS}日以上未使用です。"
                            "来週の定期整理で自動削除されます。")
            _api("PATCH", f"/channels/{ch['id']}",
                 json={"topic": stamped_topic(ch.get("topic") or "", now)})
        elif action == "clear":
            _api("PATCH", f"/channels/{ch['id']}",
                 json={"topic": cleared_topic(ch.get("topic") or "")})
        elif action == "delete":
            dm_owner(owner, f"🗑️ #{ch['name']} を定期整理で削除しました。"
                            "共有・DM保存した結果は残っています。")
            _api("DELETE", f"/channels/{ch['id']}")
    print(f"cleanup done: {counts}")
    return counts


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--dry-run", action="store_true",
                   help="対象を表示するだけで警告・削除しない")
    args = p.parse_args(argv)
    run(dry_run=args.dry_run)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
