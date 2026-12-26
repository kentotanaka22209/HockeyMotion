"""Workflow failure notifier (if: failure() step).

Posts a red embed to the originating channel and edits the deferred
interaction message, unless the job already notified (marker file
HM_NOTIFIED_FILE, written by run_job/share_job/admin_job on failure).
Env: DISCORD_TOKEN, JOB_CHANNEL_ID, JOB_APPLICATION_ID,
JOB_INTERACTION_TOKEN, JOB_LABEL. When JOB_VIDEO_URL / JOB_YOUTUBE_URL
(plus the other JOB_* inputs) are present, the failed job is recorded
in bot/data/failed_jobs.json and the error embed gets a 🔁 再試行
button (Worker re-dispatches analyze.yml from that record).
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
    components = None
    source = {"video_url": os.environ.get("JOB_VIDEO_URL", ""),
              "filename": os.environ.get("JOB_FILENAME", ""),
              "youtube_url": os.environ.get("JOB_YOUTUBE_URL", ""),
              "drill": os.environ.get("JOB_DRILL", ""),
              "start": os.environ.get("JOB_START", ""),
              "end": os.environ.get("JOB_END", ""),
              "focus": os.environ.get("JOB_FOCUS", ""),
              "hand": os.environ.get("JOB_HAND", ""),
              "mirror": os.environ.get("JOB_MIRROR", "").lower()
              in ("1", "true", "yes"),
              "pro_mode": os.environ.get("JOB_PRO_MODE", ""),
              "pro_template": os.environ.get("JOB_PRO_TEMPLATE", ""),
              "pro_video_url": os.environ.get("JOB_PRO_VIDEO_URL", ""),
              "pro_filename": os.environ.get("JOB_PRO_FILENAME", ""),
              "tier": "pro" if os.environ.get("JOB_TIER") == "pro"
                      else "standard"}
    try:
        import failed_jobs
        if failed_jobs.has_source(source):
            user_id = os.environ.get("JOB_USER_ID", "")
            failed = failed_jobs.record(
                os.environ.get("JOB_COMMAND", "analyze"), source,
                user_id or None)
            ref = failed["id"] + (f":{user_id}" if user_id else "")
            components = [{"type": 1, "components": [
                {"type": 2, "style": 1, "label": "🔁 再試行",
                 "custom_id": f"result:retry:{ref}"}]}]
    except Exception as exc:
        print(f"failed-job record failed: {_sec.redact(exc) if _sec else exc}")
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
                              "description": "サーバー側で処理が止まりました。少し待って再試行してください（詳細は管理者がログで確認できます）。"
                              + ("\n\n下のボタンで同じ動画を再試行できます。"
                                 if components else ""),
                              "color": COLOR_RED}],
                          **({"components": components} if components else {})},
                         timeout=30)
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
