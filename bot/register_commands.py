"""Slash command definitions for the serverless (Interactions Endpoint) bot.

Default: print the command JSON (registration is done separately).
With --apply: PUT the definitions to Discord using env DISCORD_TOKEN and
DISCORD_APPLICATION_ID; set DISCORD_GUILD_ID for instant guild-scoped sync,
omit it for global registration (up to 1h to propagate).

  python register_commands.py            # JSONを出力
  DISCORD_TOKEN=... DISCORD_APPLICATION_ID=... DISCORD_GUILD_ID=... \
      python register_commands.py --apply
"""
from __future__ import annotations

import argparse
import json
import os
import sys

# Discord option types: 3=string, 10=number, 11=attachment
DRILL_CHOICES = [
    {"name": "自動分類", "value": "auto"},
    {"name": "フォワードストライド", "value": "forward_stride"},
    {"name": "クロスオーバー", "value": "crossover"},
    {"name": "スティックハンドリング", "value": "stickhandling"},
    {"name": "リストショット", "value": "wrist_shot"},
    {"name": "スラップショット", "value": "slap_shot"},
    {"name": "スイープパス", "value": "sweep_pass"},
]
GENRE_CHOICES = [
    {"name": "自動", "value": "auto"},
    {"name": "スケート", "value": "skate"},
    {"name": "ハンドリング", "value": "handling"},
    {"name": "スケート+ハンドリング", "value": "skate_handling"},
    {"name": "シュート", "value": "shooting"},
    {"name": "パス", "value": "passing"},
]
HAND_CHOICES = [
    {"name": "右利き", "value": "right"},
    {"name": "左利き", "value": "left"},
]
PRO_MODE_CHOICES = [
    {"name": "自動で選ぶ", "value": "auto"},
    {"name": "テンプレートから選ぶ", "value": "template"},
    {"name": "自前プロ動画", "value": "custom"},
]
# Built-in pro templates (shared/pro_library/manifest.json). Admin-added
# custom templates are selectable from the result 比較対象を変更 select.
PRO_TEMPLATE_CHOICES = [
    {"name": "フォワードストライド", "value": "pro_stride_side"},
    {"name": "クロスオーバー", "value": "pro_crossover_front"},
    {"name": "スティックハンドリング", "value": "pro_handling_front"},
    {"name": "リストショット", "value": "pro_wrist_shot_side"},
    {"name": "スラップショット", "value": "pro_slap_shot_front"},
    {"name": "スイープパス", "value": "pro_sweep_pass_front"},
]
FOCUS_CHOICES = [
    {"name": "左", "value": "left"},
    {"name": "中央", "value": "center"},
    {"name": "右", "value": "right"},
]

COMMANDS = [
    {
        "name": "analyze",
        "description": "動画を解析して骨格・スコア・プロ比較を返す",
        "type": 1,
        "options": [
            {"name": "video", "description": "解析する動画",
             "type": 11, "required": True},
            {"name": "drill", "description": "ジャンル（パネル選択・省略時は自動適用）",
             "type": 3, "required": False, "choices": GENRE_CHOICES},
            {"name": "pro_mode", "description": "比較対象の選び方（省略で自動）",
             "type": 3, "required": False, "choices": PRO_MODE_CHOICES},
            {"name": "pro_template", "description": "比較テンプレート（pro_mode=テンプレート時）",
             "type": 3, "required": False, "choices": PRO_TEMPLATE_CHOICES},
            {"name": "pro_video", "description": "自前プロのお手本動画（pro_mode=自前プロ時）",
             "type": 11, "required": False},
            {"name": "start", "description": "開始秒",
             "type": 10, "required": False, "min_value": 0},
            {"name": "end", "description": "終了秒",
             "type": 10, "required": False, "min_value": 0},
            {"name": "focus", "description": "自分が映る位置",
             "type": 3, "required": False, "choices": FOCUS_CHOICES},
            {"name": "hand", "description": "利き手（省略で右利き）",
             "type": 3, "required": False, "choices": HAND_CHOICES},
        ],
    },
    {
        "name": "iq",
        "description": "プロの試合動画（YouTube URL）を戦術解説",
        "type": 1,
        "options": [
            {"name": "youtube_url", "description": "YouTube動画URL",
             "type": 3, "required": True},
            {"name": "start", "description": "開始秒",
             "type": 10, "required": False, "min_value": 0},
            {"name": "end", "description": "終了秒",
             "type": 10, "required": False, "min_value": 0},
        ],
    },
    {
        "name": "pb",
        "description": "自己ベストTOP5（種目別）",
        "type": 1,
        "options": [
            {"name": "drill", "description": "種目（省略で全種目）",
             "type": 3, "required": False,
             "choices": [c for c in DRILL_CHOICES if c["value"] != "auto"]},
        ],
    },
    {
        "name": "leaderboard",
        "description": "全員の種目別ベストTOP5（自分だけ表示）",
        "type": 1,
        "options": [
            {"name": "drill", "description": "種目（省略で全種目）",
             "type": 3, "required": False,
             "choices": [c for c in DRILL_CHOICES if c["value"] != "auto"]},
        ],
    },
    {
        "name": "pro",
        "description": "プロお手本ライブラリを見る",
        "type": 1,
        "options": [
            {"name": "genre", "description": "ジャンルで絞り込み（省略で全ジャンル）",
             "type": 3, "required": False,
             "choices": [c for c in GENRE_CHOICES if c["value"] != "auto"]},
            {"name": "drill", "description": "種目（省略で全種目）",
             "type": 3, "required": False,
             "choices": [c for c in DRILL_CHOICES if c["value"] != "auto"]},
        ],
    },
    {
        "name": "admin",
        "description": "管理者パネル（プロ動画管理・統計）",
        "type": 1,
    },
    {
        "name": "help",
        "description": "使い方とボタン（プライベート作成・プロ一覧・自己ベスト・クイズ）",
        "type": 1,
    },
    {
        "name": "mystats",
        "description": "自分の解析数・種目別ベスト・直近の推移",
        "type": 1,
    },
    {
        "name": "quiz",
        "description": "戦術IQクイズ（4択）",
        "type": 1,
    },
    {
        "name": "match",
        "description": "自分の試合切り抜きを戦術・判断分析",
        "type": 1,
        "options": [
            {"name": "video", "description": "試合クリップ（60秒以内推奨）",
             "type": 11, "required": True},
        ],
    },
]


def apply_commands() -> int:
    import requests
    token = os.environ.get("DISCORD_TOKEN", "").strip()
    app_id = os.environ.get("DISCORD_APPLICATION_ID", "").strip()
    guild_id = os.environ.get("DISCORD_GUILD_ID", "").strip()
    if not token or not app_id:
        print("DISCORD_TOKEN と DISCORD_APPLICATION_ID が必要です", file=sys.stderr)
        return 1
    if not token.lower().startswith("bot "):
        token = f"Bot {token}"
    if guild_id:
        url = (f"https://discord.com/api/v10/applications/{app_id}"
               f"/guilds/{guild_id}/commands")
    else:
        url = f"https://discord.com/api/v10/applications/{app_id}/commands"
    resp = requests.put(url, json=COMMANDS,
                        headers={"Authorization": token}, timeout=30)
    print(f"PUT {url} -> {resp.status_code}")
    if not resp.ok:
        print(resp.text[:500], file=sys.stderr)
        return 1
    for cmd in resp.json():
        print(f"registered /{cmd['name']} id={cmd['id']}")
    return 0


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--apply", action="store_true",
                   help="Discord APIへ登録する（既定はJSON出力のみ）")
    args = p.parse_args()
    if args.apply:
        return apply_commands()
    print(json.dumps(COMMANDS, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
