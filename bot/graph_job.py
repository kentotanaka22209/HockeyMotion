"""Per-user growth graph PNG -> result thread (📊 button).

Dispatched by the Worker (graph.yml). Reads bot/data/history.json from
the checkout, filters to JOB_USER_ID, renders with weekly.chart and
posts into JOB_CHANNEL_ID. Env: DISCORD_TOKEN, JOB_*.
"""
from __future__ import annotations

import os
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import history as hist
import weekly


def user_entries(entries, user_id):
    return [e for e in entries if e.get("user_id") == user_id]


def main() -> int:
    user_id = os.environ.get("JOB_USER_ID", "")
    channel_id = os.environ.get("JOB_CHANNEL_ID", "")
    entries = user_entries(hist.load(), user_id)
    from run_job import post_message
    if not entries:
        post_message(channel_id,
                     "📊 まだあなたの解析記録がないため、グラフを作れませんでした。",
                     [])
        return 0
    with tempfile.TemporaryDirectory() as td:
        png = weekly.chart(entries, Path(td) / "growth.png")
        best = max(entries, key=lambda e: e["overall"])
        st = weekly.trend_stats(entries)
        trend = (f" / 直近3本平均は前3本比 **{st['delta']:+d}点**"
                 if st["delta"] is not None else "")
        embed = {"title": "📊 成長グラフ",
                 "description": (f"解析 **{len(entries)}本** / 自己ベスト "
                                 f"**{best['overall']}点**"
                                 f"（{weekly.TECH_LABELS.get(best['technique'], best['technique'])}）"
                                 f" / 平均 **{st['avg']}点**{trend}"
                                 f" / 連続 **{st['streak_days']}日**"),
                 "color": weekly.COLOR_BLUE}
        post_message(channel_id, "", [png], embeds=[embed])
    print(f"posted growth graph ({len(entries)} entries)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
