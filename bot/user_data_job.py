"""User data job: leaderboard opt-out toggle + delete-my-data.

Run by .github/workflows/user-data.yml, dispatched by the Worker from
the /mystats buttons. Inputs via JOB_* env vars. The workflow commits
the data files back under the discord-data-write concurrency group;
for delete_my_data it sets HM_SKIP_MERGE=1 so commit_back.sh does not
union-merge the deleted entries back from origin/main.

Delete removes the user's own entries from history.json,
quiz_scores.json and failed_jobs.json plus their user_settings entry.
It does NOT delete Discord messages already posted, nor the weekly
snapshots under bot/backups/ (kept up to 8 generations).
"""
from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path
from typing import Dict

sys.path.insert(0, str(Path(__file__).resolve().parent))
import failed_jobs
import history as hist
import quiz_scores
import user_settings

DATA_DIR = Path(__file__).resolve().parent / "data"


def _drop_user(entries, user_id: str):
    kept = [e for e in entries if e.get("user_id") != user_id]
    return kept, len(entries) - len(kept)


def delete_user_data(user_id: str, history_path: Path, quiz_path: Path,
                     failed_path: Path, settings_path: Path) -> Dict[str, int]:
    """Remove every stored record for one user; return removed counts."""
    counts = {}
    for name, module, path in (("history", hist, history_path),
                               ("quiz_scores", quiz_scores, quiz_path),
                               ("failed_jobs", failed_jobs, failed_path)):
        kept, removed = _drop_user(module.load(path), user_id)
        if removed:
            module.save(kept, path)
        counts[name] = removed
    settings = user_settings.load(settings_path)
    counts["settings"] = 1 if user_settings.remove_user(
        settings, user_id) else 0
    if counts["settings"]:
        user_settings.save(settings, settings_path)
    return counts


def set_leaderboard_opt_out(user_id: str, opt_out: bool,
                            settings_path: Path) -> bool:
    settings = user_settings.load(settings_path)
    user_settings.set_opt_out(settings, user_id, opt_out)
    user_settings.save(settings, settings_path)
    return opt_out


def _notify(args, content: str) -> None:
    if not (args.application_id and args.interaction_token):
        return
    try:
        import interaction_notify
        interaction_notify.edit_original(
            args.application_id, args.interaction_token, content,
            args.channel_id)
    except Exception as exc:  # notification is best-effort
        print(f"notify failed: {exc}", file=sys.stderr)


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description=__doc__)
    env = os.environ.get
    p.add_argument("--action", default=env("JOB_ACTION", ""),
                   choices=["", "set_leaderboard", "delete_my_data"])
    p.add_argument("--user-id", default=env("JOB_USER_ID", ""))
    p.add_argument("--leaderboard-opt-out",
                   default=env("JOB_LEADERBOARD_OPT_OUT", ""))
    p.add_argument("--channel-id", default=env("JOB_CHANNEL_ID", ""))
    p.add_argument("--application-id", default=env("JOB_APPLICATION_ID", ""))
    p.add_argument("--interaction-token",
                   default=env("JOB_INTERACTION_TOKEN", ""))
    p.add_argument("--data-dir", default=env("BOT_DATA_DIR", "")
                   or str(DATA_DIR))
    args = p.parse_args(argv)
    if not args.action or not args.user_id:
        print("action / user_id がありません", file=sys.stderr)
        return 1
    data = Path(args.data_dir)
    if args.action == "set_leaderboard":
        opt_out = str(args.leaderboard_opt_out).lower() in (
            "1", "true", "yes")
        set_leaderboard_opt_out(args.user_id, opt_out,
                                data / "user_settings.json")
        state = "OFF（ランキングに載りません）" if opt_out else "ON"
        print(f"leaderboard opt_out={opt_out} for user")
        _notify(args, f"🏆 ランキング掲載を {state} に設定しました。"
                      "`/mystats` で確認できます。")
        return 0
    counts = delete_user_data(
        args.user_id, data / "history.json", data / "quiz_scores.json",
        data / "failed_jobs.json", data / "user_settings.json")
    total = sum(counts.values())
    print(f"deleted {total} records: {counts}")
    _notify(args, f"🗑️ あなたの記録を削除しました（解析{counts['history']}件・"
                  f"クイズ{counts['quiz_scores']}件・"
                  f"失敗記録{counts['failed_jobs']}件・設定{counts['settings']}件）。"
                  "投稿済みのDiscordメッセージと週次バックアップ"
                  "（最大8世代）は残ります。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
