"""Post per-channel guidance panels to Discord (REST API, one-shot).

Usage:
  DISCORD_TOKEN=... python post_panels.py --kind form_inbox <channel_id>
  DISCORD_TOKEN=... python post_panels.py --kind home <channel_id>
  DISCORD_TOKEN=... python post_panels.py --kind verify <channel_id>
  PANEL_KIND=match_iq PANEL_CHANNEL_IDS=111 DISCORD_TOKEN=... \
      python post_panels.py

Kinds: home / form_inbox / match_iq / growth_log / admin / verify / pro_forum
(default: form_inbox, for backward compatibility).

The verify panel is the entry gate: its button (panel:verify, handled
by worker/index.js) grants the VERIFIED_ROLE_ID role, which channel
permission overwrites use to reveal the rest of the server. The Bot
needs the Manage Roles permission and a role above the verified role.

Button-first UI: only /analyze, /help, /admin are registered slash
commands. Everything else is reached from these panels (buttons,
category selects, modals) and handled by worker/index.js, which
reuses the same handlers the old 91 commands used.

Channel layout: form-inbox is reception only (private-channel button
only, anti-spam). home adds record/IQ/pro entry buttons (ephemeral
replies). The private channel welcome (worker createPrivateChannel)
has the genre select, an options button and the 🎥 analyze button
(modal file upload). growth_log carries one select per record
category (5 rows = Discord's component-row cap). No new channel is
needed. Buttons need Worker Secret DISCORD_TOKEN and var
PRIVATE_CATEGORY_ID.
"""
from __future__ import annotations

import argparse
import os
import sys

import requests

from register_commands import UI_MENU

API = "https://discord.com/api/v10"
COLOR = 0x38BDF8


def _button(custom_id: str, label: str, style: int = 1) -> dict:
    return {"type": 2, "style": style, "label": label,
            "custom_id": custom_id}


def _panel(title: str, description: str, components=None) -> dict:
    """components: flat button list (one row) or list of rows.

    A row is either a list of components or a ready action-row dict
    (selects). Discord allows at most 5 action rows per message."""
    panel = {"embeds": [{"title": title, "description": description,
                         "color": COLOR}]}
    if components:
        rows = []
        for item in components:
            if isinstance(item, dict) and item.get("type") == 1:
                rows.append(item)
            elif isinstance(item, list):
                rows.append({"type": 1, "components": item})
            else:
                rows.append({"type": 1, "components": [item]})
        # Flat button list arrives as single-button rows; merge the
        # leading run of button-only rows back into one row.
        merged = []
        for row in rows:
            if (merged and len(row["components"]) == 1
                    and row["components"][0]["type"] == 2
                    and all(c["type"] == 2
                            for c in merged[-1]["components"])
                    and len(merged[-1]["components"]) < 5):
                merged[-1]["components"].append(row["components"][0])
            else:
                merged.append(row)
        panel["components"] = merged[:5]
    return panel


def _select(custom_id: str, placeholder: str, options) -> dict:
    return {"type": 1, "components": [{
        "type": 3, "custom_id": custom_id, "placeholder": placeholder,
        "options": [{"label": label, "value": value}
                    for value, label in options]}]}


def _stats_selects() -> list:
    """One select per record category (<=25 options each)."""
    return [
        _select(f"stats:run:{key}", f"{label} から選ぶ",
                [(name, text) for name, text in items])
        for key, (label, items) in UI_MENU.items()
    ]


_PRIVATE_BUTTON = _button("panel:private",
                          "🔒 プライベート解析チャンネルを作る")

PANELS = {
    "home": _panel(
        "📌 はじめに — HockeyMotion の使い方",
        "ホッケーの動画を解析して、骨格動画・100点スコア・"
        "プロとの比較・「今週直す1点」を返すBotです。\n\n"
        "**手順は3ステップだけ（コマンド入力は不要）**\n"
        "① 下のボタンで🔒自分専用チャンネルを作る"
        "（結果は自分にしか見えません）\n"
        "② その中で「🎥 動画を解析する」ボタンを押して動画を選ぶ"
        "（**必須は動画だけ**）\n"
        "③ 数分待つと結果がスレッドに届きます\n\n"
        "記録・IQ・お手本も下のボタンからどうぞ"
        "（表示は自分だけに見えます）。\n"
        "ここ（📌-はじめに）と🎯-form-inbox は受付専用です。"
        "解析は専用チャンネルの中で行うので、"
        "共有チャンネルが結果で埋まることはありません。",
        [[_PRIVATE_BUTTON],
         [_button("panel:records", "📊 記録を見る", 2),
          _button("panel:iq-menu", "🧠 IQ・クイズ", 2),
          _button("help:pro", "🎬 プロお手本", 2)]]),
    "form_inbox": _panel(
        "🎯 解析受付 — まず自分専用チャンネルを作ろう",
        "ここは受付専用チャンネルです。"
        "解析は自分専用チャンネルの中で行います"
        "（結果でチャンネルが埋まらないため）。\n\n"
        "**手順は3ステップだけ**\n"
        "① 下のボタンで🔒自分専用チャンネルを作る\n"
        "② その中で「🎥 動画を解析する」ボタンを押して動画を選ぶ"
        "（**必須は動画だけ**、ジャンル・解析版・比較対象は任意）\n"
        "③ 数分待つと、骨格動画・スコア・プロ比較・"
        "「今週直す1点」が届きます\n\n"
        "結果は「📩 DMに送る」「🌐 全体に共有」ボタンで"
        "送ることもできます。",
        [_PRIVATE_BUTTON]),
    "match_iq": _panel(
        "🧠 IQ・試合 — プロ解説と試合分析",
        "試合の判断力を鍛えるチャンネルです。ボタンでどうぞ。\n\n"
        "・「🧠 プロ解説」— プロの試合動画（YouTube URL）を"
        "入力すると、注目ポイントと次の練習で試す意識を解説します\n"
        "・「🏒 試合分析」— 自分の試合クリップ（60秒以内推奨）を"
        "選ぶと、戦術・判断を分析します\n"
        "・「❓ クイズ」— 戦術IQクイズ（4択・解説付き）\n\n"
        "フォーム解析は🎯-form-inbox のボタンから"
        "自分専用チャンネルを作って、その中で「🎥 動画を解析する」。",
        [[_button("panel:iq", "🧠 プロ解説（IQ）"),
          _button("panel:match", "🏒 試合分析"),
          _button("help:quiz", "❓ クイズ", 2),
          _button("help:pro", "🎬 プロお手本", 2)]]),
    "growth_log": _panel(
        "📈 記録・共有 — 成績とランキング",
        "上達の記録を見るチャンネルです。"
        "下のセレクトから見たいものを選ぶだけ"
        "（表示は自分だけに見えます）。\n\n"
        "・📊 基本 — 自分の成績・自己ベスト・目標・今日やること等\n"
        "・📈 推移 — 伸び・停滞・弱点軸の変化等\n"
        "・🎯 弱点・軸 — 5軸・撮影品質・練習プラン等\n"
        "・⚖️ 比較・内訳 — 種目バランス・タグ・点差等\n"
        "・🗓️ 習慣・その他 — 継続・曜日・CSV出力等\n\n"
        "毎週日曜21時ごろ、週間サマリー（推移グラフ・"
        "自己ベスト更新）がここに投稿されます。\n"
        "🌐-みんなの共有 には、結果画面の「全体に共有」ボタンで"
        "共有された解析が集まります。",
        _stats_selects()),
    "admin": _panel(
        "🛠️ 管理者パネル",
        "管理者専用チャンネルです。\n\n"
        "・下のボタン（または `/admin`）— プロお手本動画の"
        "一覧／追加／編集／削除、利用統計、ヘルスチェック\n"
        "・メンテナンス開始／解除は Cloudflare Worker の変数 "
        "`MAINTENANCE_MESSAGE` で切り替え（設定すると新規解析を"
        "止め、管理者だけ通ります）\n"
        "・☁️-colab-queue は密集した試合映像など、"
        "Colabで精密解析する動画の置き場です。\n\n"
        "通常の解析は🎯-form-inbox から自分専用チャンネルを"
        "作って、その中で「🎥 動画を解析する」。",
        [[_button("admin:list", "🎬 プロ動画一覧"),
          _button("admin:add", "➕ プロ動画追加", 3),
          _button("admin:edit", "✏️ プロ動画編集")],
         [_button("admin:delete", "🗑️ プロ動画削除", 4),
          _button("admin:stats", "📊 統計"),
          _button("admin:health", "🩺 ヘルスチェック", 2)]]),
    "verify": _panel(
        "✅ 認証 — まずここで認証しよう",
        "Hockey Lab へようこそ！荒らし防止のため、認証が済むまで"
        "他のチャンネルは見えません。\n\n"
        "**下の「✅ 認証する」ボタンを押すだけ**で認証が完了し、"
        "全チャンネルが見えるようになります。\n\n"
        "・動画の解析は自分専用チャンネルの中で行います"
        "（🎯-form-inbox のボタンから作成）\n"
        "・他の人の結果や記録を荒らす行為は禁止です\n"
        "・困ったら📌-はじめに のボタンからどうぞ\n\n"
        "すでに認証済みの人は、押しても「認証済み」と"
        "表示されるだけなので大丈夫です。",
        [_button("panel:verify", "✅ 認証する", 3)]),
    "pro_forum": _panel(
        "🎬 プロ動画フォーラム — お手本の使い方",
        "プロのお手本動画を種目別に見る場所です。\n\n"
        "・下の「🎬 プロお手本を見る」ボタン — お手本リスト\n"
        "・解析時に比べる相手は自動/お手本リスト/自前動画から選べます"
        "（専用チャンネルの「⚙️ 解析オプション」）\n"
        "・結果画面の「🎬 比較対象を変更」で後から切替もできます\n"
        "・良いプロ動画を見つけたら管理者へ。管理者パネルから"
        "お手本に追加できます（外部URL記録）\n\n"
        "フォーラム投稿のタグは種目名（ストライド/クロス/"
        "ハンドリング/シュート/パス）で揃えると探しやすいです。",
        [_button("help:pro", "🎬 プロお手本を見る", 1),
         _PRIVATE_BUTTON]),
}

# Backward compatibility: the old single panel was the form-inbox one.
PANEL = PANELS["form_inbox"]


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--kind", default=os.environ.get("PANEL_KIND",
                                                         "form_inbox"),
                        choices=sorted(PANELS),
                        help="どのチャンネル用のパネルか（既定 form_inbox）")
    parser.add_argument("channel_ids", nargs="*",
                        help="投稿先チャンネルID（複数可）")
    args = parser.parse_args(argv)
    token = os.environ.get("DISCORD_TOKEN", "").strip()
    if not token:
        print("DISCORD_TOKEN が必要です", file=sys.stderr)
        return 1
    if not token.lower().startswith("bot "):
        token = f"Bot {token}"
    ids = args.channel_ids or [
        x.strip() for x in os.environ.get("PANEL_CHANNEL_IDS", "").split(",")
        if x.strip()]
    if not ids:
        print("チャンネルIDを引数か PANEL_CHANNEL_IDS で指定してください",
              file=sys.stderr)
        return 1
    panel = PANELS[args.kind]
    for cid in ids:
        resp = requests.post(f"{API}/channels/{cid}/messages", json=panel,
                             headers={"Authorization": token}, timeout=30)
        print(f"POST panel[{args.kind}] -> {cid}: {resp.status_code}")
        if not resp.ok:
            print(resp.text[:300], file=sys.stderr)
            return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
