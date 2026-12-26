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

COMMANDS = [
    {
        "name": "analyze",
        "description": "動画を解析（専用チャンネル/スレッド内）。必須は動画だけ",
        "type": 1,
        "options": [
            {"name": "video", "description": "【必須】解析したい自分の動画（15秒くらいまで）",
             "type": 11, "required": True},
            {"name": "drill", "description": "【任意】動きの種類。省略で自動判定",
             "type": 3, "required": False, "choices": GENRE_CHOICES},
            {"name": "pro_mode", "description": "【任意】比べる相手の選び方。省略で自動",
             "type": 3, "required": False, "choices": PRO_MODE_CHOICES},
            {"name": "pro_template", "description": "【任意】お手本リストから選ぶ時だけ指定",
             "type": 3, "required": False, "choices": PRO_TEMPLATE_CHOICES},
            {"name": "pro_video", "description": "【任意】自分の動画と比べる時だけ添付",
             "type": 11, "required": False},
            {"name": "start", "description": "【任意】動画の何秒目から解析するか",
             "type": 10, "required": False, "min_value": 0},
            {"name": "end", "description": "【任意】動画の何秒目まで解析するか",
             "type": 10, "required": False, "min_value": 0},
            {"name": "focus", "description": "【任意】画面で自分がいる位置（複数人映る時）",
             "type": 3, "required": False, "choices": FOCUS_CHOICES},
            {"name": "hand", "description": "【任意】利き手。省略で右利き",
             "type": 3, "required": False, "choices": HAND_CHOICES},
            {"name": "tags", "description": "【任意】あとで探す用タグ（例: 試合前,膝）/findで検索",
             "type": 3, "required": False, "max_length": 120},
            {"name": "tier", "description": "【任意】解析の版。省略で通常版。上位版はColab GPUで精密だが時間がかかる",
             "type": 3, "required": False, "choices": TIER_CHOICES},
        ],
    },
    {
        "name": "iq",
        "description": "プロの試合動画を戦術解説（🧠-match-iqで使う）",
        "type": 1,
        "options": [
            {"name": "youtube_url", "description": "【必須】解説してほしいYouTube動画のURL",
             "type": 3, "required": True},
            {"name": "start", "description": "【任意】動画の何秒目から解析するか",
             "type": 10, "required": False, "min_value": 0},
            {"name": "end", "description": "【任意】動画の何秒目まで解析するか",
             "type": 10, "required": False, "min_value": 0},
        ],
    },
    {
        "name": "pb",
        "description": "自分の自己ベストTOP5を見る（📈-growth-log）",
        "type": 1,
        "options": [
            {"name": "drill", "description": "【任意】種目。省略で全種目",
             "type": 3, "required": False,
             "choices": [c for c in DRILL_CHOICES if c["value"] != "auto"]},
        ],
    },
    {
        "name": "leaderboard",
        "description": "全員のベストTOP5を見る（自分だけ表示）",
        "type": 1,
        "options": [
            {"name": "drill", "description": "【任意】種目。省略で全種目",
             "type": 3, "required": False,
             "choices": [c for c in DRILL_CHOICES if c["value"] != "auto"]},
        ],
    },
    {
        "name": "pro",
        "description": "プロのお手本動画リストを見る",
        "type": 1,
        "options": [
            {"name": "genre", "description": "【任意】動きの種類で絞り込み",
             "type": 3, "required": False,
             "choices": [c for c in GENRE_CHOICES if c["value"] != "auto"]},
            {"name": "drill", "description": "【任意】種目。省略で全種目",
             "type": 3, "required": False,
             "choices": [c for c in DRILL_CHOICES if c["value"] != "auto"]},
        ],
    },
    {
        "name": "admin",
        "description": "管理者専用：お手本動画の管理と統計",
        "type": 1,
    },
    {
        "name": "help",
        "description": "使い方を3ステップで表示（まずこれ）",
        "type": 1,
    },
    {
        "name": "mystats",
        "description": "自分の成績と上達の推移を見る",
        "type": 1,
    },
    {
        "name": "quiz",
        "description": "戦術IQクイズに挑戦（4択・解説付き）",
        "type": 1,
    },
    {
        "name": "compare",
        "description": "同じ種目の直近2本を比較（自分だけ表示）",
        "type": 1,
        "options": [
            {"name": "drill", "description": "【任意】種目。省略で最新の種目",
             "type": 3, "required": False,
             "choices": [c for c in DRILL_CHOICES if c["value"] != "auto"]},
        ],
    },
    {
        "name": "find",
        "description": "自分の過去解析をタグ・種目・点数で検索（自分だけ表示）",
        "type": 1,
        "options": [
            {"name": "query", "description": "【任意】タグ/種目名/日付(2026-12)等。省略で最新",
             "type": 3, "required": False, "max_length": 80},
            {"name": "min_score", "description": "【任意】この点数以上だけ",
             "type": 10, "required": False, "min_value": 0, "max_value": 100},
        ],
    },
    {
        "name": "goal",
        "description": "目標点までの差と到達目安を見る（自分だけ表示）",
        "type": 1,
        "options": [
            {"name": "target", "description": "【任意】目標点（省略で自己ベスト+5）",
             "type": 10, "required": False, "min_value": 1, "max_value": 100},
            {"name": "drill", "description": "【任意】種目。省略で最新の種目",
             "type": 3, "required": False,
             "choices": [c for c in DRILL_CHOICES if c["value"] != "auto"]},
        ],
    },
    {
        "name": "drill",
        "description": "弱点軸に合わせた今日の練習メニュー（自分だけ表示）",
        "type": 1,
        "options": [
            {"name": "drill", "description": "【任意】種目。省略で直近の記録から",
             "type": 3, "required": False,
             "choices": [c for c in DRILL_CHOICES if c["value"] != "auto"]},
        ],
    },
    {
        "name": "streak",
        "description": "直近14日の活動と連続日数を見る（自分だけ表示）",
        "type": 1,
    },
    {
        "name": "report",
        "description": "直近7/28日の自分のレポートを見る（自分だけ表示）",
        "type": 1,
    },
    {
        "name": "checklist",
        "description": "撮影前チェックリスト（ジャンル別・どこでも可）",
        "type": 1,
        "options": [
            {"name": "genre", "description": "【任意】動きの種類。省略で共通",
             "type": 3, "required": False, "choices": GENRE_CHOICES},
        ],
    },
    {
        "name": "badge",
        "description": "実績バッジの獲得状況を見る（自分だけ表示）",
        "type": 1,
    },
    {
        "name": "today",
        "description": "今日やること（解析・クイズ・重点軸）を見る",
        "type": 1,
    },
    {
        "name": "next",
        "description": "次に撮るべき種目と意識する軸を見る（自分だけ表示）",
        "type": 1,
    },
    {
        "name": "consistency",
        "description": "同じ種目のスコア安定度（中央値・ばらつき）を見る",
        "type": 1,
        "options": [
            {"name": "drill", "description": "【任意】種目。省略で最新の種目",
             "type": 3, "required": False,
             "choices": [c for c in DRILL_CHOICES if c["value"] != "auto"]},
        ],
    },
    {
        "name": "forecast",
        "description": "今のペースでのスコア予測と目標到達目安（自分だけ表示）",
        "type": 1,
        "options": [
            {"name": "target", "description": "【任意】目標点（省略で自己ベスト+5）",
             "type": 10, "required": False, "min_value": 1, "max_value": 100},
            {"name": "drill", "description": "【任意】種目。省略で最新の種目",
             "type": 3, "required": False,
             "choices": [c for c in DRILL_CHOICES if c["value"] != "auto"]},
        ],
    },
    {
        "name": "axis",
        "description": "5軸プロフィール（強み・弱点軸）を見る（自分だけ表示）",
        "type": 1,
    },
    {
        "name": "plan",
        "description": "履歴から作る7日間の練習プラン（自分だけ表示）",
        "type": 1,
    },
    {
        "name": "warmup",
        "description": "撮影前5分ウォームアップ（ジャンル別・どこでも可）",
        "type": 1,
        "options": [
            {"name": "genre", "description": "【任意】動きの種類。省略で共通",
             "type": 3, "required": False, "choices": GENRE_CHOICES},
        ],
    },
    {
        "name": "season",
        "description": "月ごとの本数・平均・ベストを見る（自分だけ表示）",
        "type": 1,
    },
    {
        "name": "milestone",
        "description": "次の本数・スコア・継続マイルストーンを見る（自分だけ表示）",
        "type": 1,
    },
    {
        "name": "calendar",
        "description": "直近28日の活動カレンダーを見る（自分だけ表示）",
        "type": 1,
    },
    {
        "name": "export",
        "description": "自分の直近30本をCSV形式で見る（自分だけ表示）",
        "type": 1,
    },
    {
        "name": "sessions",
        "description": "直近7セッション（日別）の本数・平均・ベスト（自分だけ表示）",
        "type": 1,
    },
    {
        "name": "peak",
        "description": "ベストセッション・最多セッション・最高の1本（自分だけ表示）",
        "type": 1,
    },
    {
        "name": "volume",
        "description": "直近4週の練習量（本数と平均）を見る（自分だけ表示）",
        "type": 1,
    },
    {
        "name": "recovery",
        "description": "最終記録からの間隔と休み方の目安（自分だけ表示）",
        "type": 1,
    },
    {
        "name": "distribution",
        "description": "自分のスコア分布（点数帯ヒストグラム・中央値）（自分だけ表示）",
        "type": 1,
    },
    {
        "name": "weekday",
        "description": "曜日ごとの本数・平均点を見る（自分だけ表示）",
        "type": 1,
    },
    {
        "name": "balance",
        "description": "種目ごとの本数割合・平均を見る（自分だけ表示）",
        "type": 1,
    },
    {"name": "momentum", "description": "直近の勢い（直近5本vs前5本・連続記録）", "type": 1},
    {"name": "hour", "description": "時間帯別の本数・平均（JST）", "type": 1},
    {"name": "grade", "description": "グレード分布と次のグレードまで", "type": 1},
    {"name": "records", "description": "5軸それぞれの自己記録", "type": 1},
    {"name": "improve", "description": "最初5本vs直近5本の改善率", "type": 1},
    {"name": "focus", "description": "弱点軸の頻度（どこを直すか）", "type": 1},
    {"name": "tags", "description": "タグ別の本数・平均・ベスト（自分だけ表示）", "type": 1},
    {"name": "recent", "description": "直近10本と同種目の前回比（自分だけ表示）", "type": 1},
    {"name": "synergy", "description": "5軸の連動（相関）を見る（自分だけ表示）", "type": 1},
    {"name": "gap", "description": "撮影間隔の統計（自分だけ表示）", "type": 1},
    {"name": "range", "description": "種目ごとのスコア範囲（四分位）（自分だけ表示）", "type": 1},
    {"name": "plateau", "description": "停滞判定（直近の傾き）（自分だけ表示）", "type": 1},
    {"name": "firstlast", "description": "初回→直近の伸び（自分だけ表示）", "type": 1},
    {"name": "variety", "description": "種目の多様性（自分だけ表示）", "type": 1},
    {"name": "percentile", "description": "自分の位置・百分位（自分だけ表示）", "type": 1},
    {"name": "efficiency", "description": "伸びの効率（1本/1週間あたり）（自分だけ表示）", "type": 1},
    {"name": "axisgap", "description": "軸ギャップ（最強−最弱の推移）（自分だけ表示）", "type": 1},
    {"name": "bestday", "description": "ベストデー（日別平均TOP3）（自分だけ表示）", "type": 1},
    {"name": "volatility", "description": "スコアの振れ幅と床（自分だけ表示）", "type": 1},
    {"name": "heatmap", "description": "撮影ヒートマップ（曜日×時間帯）（自分だけ表示）", "type": 1},
    {"name": "depth", "description": "セッション内の位置別スコア（自分だけ表示）", "type": 1},
    {"name": "weekend", "description": "平日 vs 週末のスコア（自分だけ表示）", "type": 1},
    {"name": "ceiling", "description": "天井（上位3本平均）と普段の差（自分だけ表示）", "type": 1},
    {"name": "peakwindow", "description": "ピーク期（5本移動平均の最高期）（自分だけ表示）", "type": 1},
    {"name": "rhythm", "description": "撮影リズムの規則性（間隔のばらつき）（自分だけ表示）", "type": 1},
    {"name": "weaktrend", "description": "弱点軸の推移（前半→直近）（自分だけ表示）", "type": 1},
    {"name": "drought", "description": "ベスト更新からの日数（種目別）（自分だけ表示）", "type": 1},
    {"name": "sessionbest", "description": "日別ベストの推移（自分だけ表示）", "type": 1},
    {"name": "techgap", "description": "種目間ギャップ（最強−最弱）（自分だけ表示）", "type": 1},
    {"name": "quality", "description": "撮影品質（信頼度・検出率）（自分だけ表示）", "type": 1},
    {"name": "coverage", "description": "軸カバー率（70点以上の割合）（自分だけ表示）", "type": 1},
    {"name": "metrics", "description": "生指標の推移（膝角・ヘッドアップ等）（自分だけ表示）", "type": 1},
    {"name": "genremix", "description": "ジャンル配分（自分だけ表示）", "type": 1},
    {"name": "promix", "description": "比較対象の配分（自動/テンプレ/自前）（自分だけ表示）", "type": 1},
    {"name": "shooting", "description": "シュート指標の推移（自分だけ表示）", "type": 1},
    {"name": "handmix", "description": "利き手・L/R反転の内訳（自分だけ表示）", "type": 1},
    {"name": "tagrate", "description": "タグ付け率（自分だけ表示）", "type": 1},
    {"name": "prouse", "description": "比較したプロの内訳（自分だけ表示）", "type": 1},
    {"name": "detecttrend", "description": "骨格検出率の推移（自分だけ表示）", "type": 1},
    {"name": "archive", "description": "アーカイブ完全度（リンク・元動画・タグ）（自分だけ表示）", "type": 1},
    {"name": "strongtrend", "description": "強み軸の推移（前半→直近）（自分だけ表示）", "type": 1},
    {"name": "techtrend", "description": "種目別の推移・前半→直近（自分だけ表示）", "type": 1},
    {"name": "conftrend", "description": "信頼度の内訳の推移（自分だけ表示）", "type": 1},
    {"name": "topclips", "description": "自分の高得点クリップTOP5（自分だけ表示）", "type": 1},
    {"name": "floortrend", "description": "床（下位25%）の推移（自分だけ表示）", "type": 1},
    {"name": "lowclips", "description": "自分の低得点クリップTOP5（自分だけ表示）", "type": 1},
    {"name": "genretrend", "description": "ジャンル別の推移・前半→直近（自分だけ表示）", "type": 1},
    {"name": "recentbest", "description": "直近7/28日のベストと全期間ベスト（自分だけ表示）", "type": 1},
    {"name": "tagperf", "description": "タグ付きとタグなしの点差（自分だけ表示）", "type": 1},
    {"name": "handperf", "description": "利き手指定別の点差（自分だけ表示）", "type": 1},
    {"name": "mirrorperf", "description": "L/R反転と通常の点差（自分だけ表示）", "type": 1},
    {"name": "voltrend", "description": "撮影ペースの推移・直近28日vs前28日（自分だけ表示）", "type": 1},
    {"name": "consisttrend", "description": "スコアのばらつきの推移（自分だけ表示）", "type": 1},
    {"name": "comeback", "description": "ブランク明けのスコア変化（自分だけ表示）", "type": 1},
    {"name": "outlier", "description": "平均から外れたクリップ（自分だけ表示）", "type": 1},
    {"name": "dormant", "description": "しばらく撮っていない種目（自分だけ表示）", "type": 1},
    {"name": "climb", "description": "自己ベスト更新の履歴（自分だけ表示）", "type": 1},
    {
        "name": "voice",
        "description": "音声メモの残し方ガイド（練習直後の気づきを記録）",
        "type": 1,
    },
    {
        "name": "match",
        "description": "自分の試合クリップを分析（🧠-match-iqで使う）",
        "type": 1,
        "options": [
            {"name": "video", "description": "【必須】自分の試合クリップ（60秒以内推奨）",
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
