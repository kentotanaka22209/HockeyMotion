"""Workflow failure notifier (if: failure() step).

Posts a red embed to the originating channel and edits the deferred
interaction message, unless the job already notified (marker file
HM_NOTIFIED_FILE, written by run_job/share_job/admin_job on failure).
Env: DISCORD_TOKEN, JOB_CHANNEL_ID, JOB_APPLICATION_ID,
JOB_INTERACTION_TOKEN, JOB_LABEL.
"""
import json
import os
from pathlib import Path

import requests
try:
    import security as _sec
except ImportError:  # pragma: no cover
    _sec = None

API = "https://discord.com/api/v10"
COLOR_RED = 0xEF4444


def main() -> int:
    if Path(os.environ.get("HM_NOTIFIED_FILE", "/tmp/hm_notified")).exists():
        print("already notified by job; skipping")
        return 0
    label = os.environ.get("JOB_LABEL", "ジョブ")
    channel_id = os.environ.get("JOB_CHANNEL_ID", "")
    app_id = os.environ.get("JOB_APPLICATION_ID", "")
    token = os.environ.get("JOB_INTERACTION_TOKEN", "")
    bot_token = os.environ.get("DISCORD_TOKEN", "").strip()
    if channel_id and bot_token:
        auth = bot_token if bot_token.lower().startswith("bot ") else f"Bot {bot_token}"
        try:
            requests.post(f"{API}/channels/{channel_id}/messages",
                          headers={"Authorization": auth},
                          json={"embeds": [{
                              "title": f"❌ {label}に失敗しました",
                              "description": "GitHub Actionsの実行ログを確認してください。",
                              "color": COLOR_RED}]}, timeout=30)
        except Exception as exc:
            print(f"channel notify failed: {_sec.redact(exc) if _sec else exc}")
    if app_id and token:
        try:
            requests.patch(
                f"{API}/webhooks/{app_id}/{token}/messages/@original",
                json={"content": f"❌ {label}に失敗しました。"}, timeout=30)
        except Exception as exc:
            print(f"edit @original failed: {_sec.redact(exc) if _sec else exc}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
