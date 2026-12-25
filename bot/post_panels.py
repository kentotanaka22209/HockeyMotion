"""Post button panels to channels (REST API, one-shot).

Usage:
  DISCORD_TOKEN=... python post_panels.py <channel_id> [channel_id...]
  PANEL_CHANNEL_IDS=111,222 DISCORD_TOKEN=... python post_panels.py

Panel: explanation embed + [🔒 プライベート解析チャンネルを作る] button.
The button is handled by worker/index.js (needs Worker Secret DISCORD_TOKEN
and var PRIVATE_CATEGORY_ID).
"""
from __future__ import annotations

import os
import sys

import requests

API = "https://discord.com/api/v10"
PANEL = {
    "embeds": [{
        "title": "🏒 HockeyMotion 解析パネル",
        "description": (
            "動画を解析して骨格・スコア・プロ比較・改善キューを返します。\n\n"
            "🔒 **プライベート解析チャンネル**を作ると、自分だけ見える場所で"
            "`/analyze` が使えます（終わったら削除ボタンで消せます）。\n"
            "下のセレクトでジャンルを選んでおけば（15分保持）、"
            "`/analyze` は動画を添付するだけでOKです。\n"
            "比較対象は `/analyze` の pro_mode で自動／テンプレート／"
            "自前プロ動画から選べ、結果画面でも変更できます。\n"
            "結果は「📩 DMに送る」「🌐 全体に共有」ボタンで送れます。"),
        "color": 0x38BDF8,
    }],
    "components": [
        {"type": 1, "components": [{
            "type": 3, "custom_id": "panel:genre",
            "placeholder": "ジャンルを選ぶ（選んだら/analyzeで動画添付だけ）",
            "options": [
                {"label": "⛸️ スケート", "value": "skate"},
                {"label": "🏒 ハンドリング", "value": "handling"},
                {"label": "⛸️🏒 スケート+ハンドリング", "value": "skate_handling"},
                {"label": "🥅 シュート", "value": "shooting"},
                {"label": "🎯 パス", "value": "passing"},
                {"label": "🤖 自動判定", "value": "auto"},
            ]}]},
        {"type": 1, "components": [
            {"type": 2, "style": 1,
             "label": "🔒 プライベート解析チャンネルを作る",
             "custom_id": "panel:private"},
        ]},
    ],
}


def main(argv=None) -> int:
    token = os.environ.get("DISCORD_TOKEN", "").strip()
    if not token:
        print("DISCORD_TOKEN が必要です", file=sys.stderr)
        return 1
    if not token.lower().startswith("bot "):
        token = f"Bot {token}"
    ids = list(argv if argv is not None else sys.argv[1:])
    if not ids:
        ids = [x.strip() for x in os.environ.get("PANEL_CHANNEL_IDS", "").split(",")
               if x.strip()]
    if not ids:
        print("チャンネルIDを引数か PANEL_CHANNEL_IDS で指定してください",
              file=sys.stderr)
        return 1
    for cid in ids:
        resp = requests.post(f"{API}/channels/{cid}/messages", json=PANEL,
                             headers={"Authorization": token}, timeout=30)
        print(f"POST panel -> {cid}: {resp.status_code}")
        if not resp.ok:
            print(resp.text[:300], file=sys.stderr)
            return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
