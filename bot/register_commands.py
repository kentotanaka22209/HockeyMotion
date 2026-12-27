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
    {"name": "自動で選ぶ（おすすめ）", "value": "auto"},
    {"name": "お手本リストから選ぶ", "value": "template"},
    {"name": "自分の動画と比べる", "value": "custom"},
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
TIER_CHOICES = [
    {"name": "通常版（速い・おすすめ）", "value": "standard"},
    {"name": "上位版 Colab GPU（精密・数分〜10分）", "value": "pro"},
]
FOCUS_CHOICES = [
    {"name": "左", "value": "left"},
    {"name": "中央", "value": "center"},
    {"name": "右", "value": "right"},
]

# 登録スラッシュコマンドは3件だけ（analyze=代替経路、help、admin）。
# それ以外は全てボタン/セレクト/モーダル（下の UI_MENU）。
COMMANDS = [
    {
        "name": "analyze",
        "description": "動画を解析（専用チャンネル内・ボタンが使えない時の代替）。必須は動画だけ",
        "type": 1,
        "options": [
            {
                "name": "video",
                "description": "【必須】解析したい自分の動画（15秒くらいまで）",
                "type": 11,
                "required": True
            },
            {
                "name": "drill",
                "description": "【任意】動きの種類。省略で自動判定",
                "type": 3,
                "required": False,
                "choices": [
                    {
                        "name": "自動",
                        "value": "auto"
                    },
                    {
                        "name": "スケート",
                        "value": "skate"
                    },
                    {
                        "name": "ハンドリング",
                        "value": "handling"
                    },
                    {
                        "name": "スケート+ハンドリング",
                        "value": "skate_handling"
                    },
                    {
                        "name": "シュート",
                        "value": "shooting"
                    },
                    {
                        "name": "パス",
                        "value": "passing"
                    }
                ]
            },
            {
                "name": "pro_mode",
                "description": "【任意】比べる相手の選び方。省略で自動",
                "type": 3,
                "required": False,
                "choices": [
                    {
                        "name": "自動で選ぶ（おすすめ）",
                        "value": "auto"
                    },
                    {
                        "name": "お手本リストから選ぶ",
                        "value": "template"
                    },
                    {
                        "name": "自分の動画と比べる",
                        "value": "custom"
                    }
                ]
            },
            {
                "name": "pro_template",
                "description": "【任意】お手本リストから選ぶ時だけ指定",
                "type": 3,
                "required": False,
                "choices": [
                    {
                        "name": "フォワードストライド",
                        "value": "pro_stride_side"
                    },
                    {
                        "name": "クロスオーバー",
                        "value": "pro_crossover_front"
                    },
                    {
                        "name": "スティックハンドリング",
                        "value": "pro_handling_front"
                    },
                    {
                        "name": "リストショット",
                        "value": "pro_wrist_shot_side"
                    },
                    {
                        "name": "スラップショット",
                        "value": "pro_slap_shot_front"
                    },
                    {
                        "name": "スイープパス",
                        "value": "pro_sweep_pass_front"
                    }
                ]
            },
            {
                "name": "pro_video",
                "description": "【任意】自分の動画と比べる時だけ添付",
                "type": 11,
                "required": False
            },
            {
                "name": "start",
                "description": "【任意】動画の何秒目から解析するか",
                "type": 10,
                "required": False,
                "min_value": 0
            },
            {
                "name": "end",
                "description": "【任意】動画の何秒目まで解析するか",
                "type": 10,
                "required": False,
                "min_value": 0
            },
            {
                "name": "focus",
                "description": "【任意】画面で自分がいる位置（複数人映る時）",
                "type": 3,
                "required": False,
                "choices": [
                    {
                        "name": "左",
                        "value": "left"
                    },
                    {
                        "name": "中央",
                        "value": "center"
                    },
                    {
                        "name": "右",
                        "value": "right"
                    }
                ]
            },
            {
                "name": "hand",
                "description": "【任意】利き手。省略で右利き",
                "type": 3,
                "required": False,
                "choices": [
                    {
                        "name": "右利き",
                        "value": "right"
                    },
                    {
                        "name": "左利き",
                        "value": "left"
                    }
                ]
            },
            {
                "name": "tags",
                "description": "【任意】あとで探す用タグ（例: 試合前,膝）/findで検索",
                "type": 3,
                "required": False,
                "max_length": 120
            },
            {
                "name": "tier",
                "description": "【任意】解析の版。省略で通常版。上位版はColab GPUで精密だが時間がかかる",
                "type": 3,
                "required": False,
                "choices": [
                    {
                        "name": "通常版（速い・おすすめ）",
                        "value": "standard"
                    },
                    {
                        "name": "上位版 Colab GPU（精密・数分〜10分）",
                        "value": "pro"
                    }
                ]
            }
        ]
    },
    {
        "name": "help",
        "description": "使い方（ボタン中心の案内）",
        "type": 1
    },
    {
        "name": "admin",
        "description": "管理者専用：お手本動画の管理と統計",
        "type": 1
    }
]

# --- Button/select/modal UI menu (NOT slash commands) ---
# 旧94コマンド中91件は登録せず、パネルのボタン/セレクト/モーダルから
# worker/index.js の同じハンドラを呼ぶ。ここは post_panels.py が
# 📈growth-log パネルのカテゴリ別セレクトを組み立てるための正本で、
# worker/index.js の STATS_CATEGORIES と一致させる（テストで照合）。
UI_MENU = {
    "basic": ("📊 基本", [
        ("mystats", "自分の成績・推移"),
        ("pb", "自己ベストTOP5"),
        ("leaderboard", "全員のベストTOP5"),
        ("compare", "直近2本を比較"),
        ("find", "過去解析を検索"),
        ("goal", "目標までの差"),
        ("drill", "今日の練習メニュー"),
        ("streak", "継続・連続日数"),
        ("report", "7/28日レポート"),
        ("today", "今日やること"),
        ("next", "次に撮る1本"),
        ("badge", "実績バッジ"),
        ("recent", "直近10本"),
        ("topclips", "高得点クリップTOP5"),
        ("lowclips", "低得点クリップTOP5"),
        ("quiz", "戦術IQクイズ"),
    ]),
    "trend": ("📈 推移", [
        ("forecast", "スコア予測"),
        ("consistency", "スコア安定度"),
        ("improve", "改善率"),
        ("firstlast", "初回→直近の伸び"),
        ("climb", "ベスト更新履歴"),
        ("plateau", "停滞判定"),
        ("momentum", "直近の勢い"),
        ("volatility", "振れ幅と床"),
        ("ceiling", "天井と普段の差"),
        ("peakwindow", "ピーク期"),
        ("weaktrend", "弱点軸の推移"),
        ("strongtrend", "強み軸の推移"),
        ("techtrend", "種目別の推移"),
        ("genretrend", "ジャンル別の推移"),
        ("floortrend", "床の推移"),
        ("conftrend", "信頼度の推移"),
        ("detecttrend", "検出率の推移"),
        ("voltrend", "撮影ペースの推移"),
        ("consisttrend", "ばらつきの推移"),
        ("recentbest", "直近ベスト"),
        ("sessionbest", "日別ベストの推移"),
    ]),
    "axis": ("🎯 弱点・軸", [
        ("axis", "5軸プロフィール"),
        ("focus", "弱点軸の頻度"),
        ("axisgap", "軸ギャップ推移"),
        ("coverage", "軸カバー率"),
        ("records", "軸別自己記録"),
        ("grade", "グレード分布"),
        ("synergy", "軸の連動"),
        ("quality", "撮影品質"),
        ("metrics", "生指標の推移"),
        ("shooting", "シュート指標"),
        ("checklist", "撮影チェックリスト"),
        ("warmup", "撮影前ウォームアップ"),
        ("plan", "7日間練習プラン"),
        ("pro", "プロお手本リスト"),
    ]),
    "mix": ("⚖️ 比較・内訳", [
        ("balance", "種目バランス"),
        ("variety", "種目の多様性"),
        ("percentile", "自分の位置・百分位"),
        ("efficiency", "伸びの効率"),
        ("techgap", "種目間ギャップ"),
        ("genremix", "ジャンル配分"),
        ("promix", "比較対象の配分"),
        ("handmix", "利き手・反転内訳"),
        ("tagrate", "タグ付け率"),
        ("prouse", "比較したプロ内訳"),
        ("archive", "アーカイブ完全度"),
        ("tags", "タグ別集計"),
        ("tagperf", "タグ有無の点差"),
        ("handperf", "利き手別の点差"),
        ("mirrorperf", "反転有無の点差"),
        ("distribution", "スコア分布"),
        ("range", "種目別スコア範囲"),
    ]),
    "habit": ("🗓️ 習慣・その他", [
        ("season", "月別サマリー"),
        ("milestone", "次のマイルストーン"),
        ("calendar", "28日活動カレンダー"),
        ("export", "直近30本CSV"),
        ("sessions", "日別セッション"),
        ("peak", "ピーク記録"),
        ("volume", "練習量"),
        ("recovery", "休み方の目安"),
        ("weekday", "曜日別"),
        ("hour", "時間帯別"),
        ("heatmap", "撮影ヒートマップ"),
        ("depth", "セッション位置別"),
        ("weekend", "平日vs週末"),
        ("rhythm", "撮影リズム"),
        ("drought", "ベスト更新からの日数"),
        ("gap", "撮影間隔"),
        ("outlier", "外れ値クリップ"),
        ("comeback", "ブランク明け"),
        ("dormant", "撮っていない種目"),
        ("bestday", "ベストデー"),
        ("voice", "音声メモガイド"),
    ]),
}
# ボタン/モーダル入口の残り（iq/match=🧠match-iqパネル）
UI_BUTTON_COMMANDS = ["iq", "match"]
UI_ONLY_COMMANDS = [n for _, items in UI_MENU.values() for n, _ in items] + UI_BUTTON_COMMANDS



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
