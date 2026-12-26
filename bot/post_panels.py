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

Channel layout: form-inbox and home are reception only -- the panel
there is just the "create a private channel" button, with no genre
select, so nobody runs /analyze in the shared channel and spams it
with results. The genre select lives inside the private channel
(worker/index.js createPrivateChannel). Buttons are handled by
worker/index.js (needs Worker Secret DISCORD_TOKEN and var
PRIVATE_CATEGORY_ID).
"""
from __future__ import annotations

import argparse
import os
import sys

import requests

API = "https://discord.com/api/v10"
COLOR = 0x38BDF8


def _button(custom_id: str, label: str, style: int = 1) -> dict:
    return {"type": 2, "style": style, "label": label,
            "custom_id": custom_id}


def _panel(title: str, description: str, components=None) -> dict:
    panel = {"embeds": [{"title": title, "description": description,
                         "color": COLOR}]}
    if components:
        panel["components"] = [{"type": 1, "components": components}]
    return panel


_PRIVATE_BUTTON = _button("panel:private",
                          "🔒 プライベート解析チャンネルを作る")

PANELS = {
    "home": _panel(
        "📌 はじめに — HockeyMotion の使い方",
        "ホッケーの動画を解析して、骨格動画・100点スコア・"
        "プロとの比較・「今週直す1点」を返すBotです。\n\n"
        "**手順は3ステップだけ**\n"
        "① 下のボタンで🔒自分専用チャンネルを作る"
        "（結果は自分にしか見えません）\n"
        "② その中で `/analyze` と打って、動画を添付する"
        "（**必須は動画だけ**、他は全部任意）\n"
        "③ 数分待つと結果がスレッドに届きます\n\n"
        "解析の版は `tier` で選べます。省略で通常版（速い）、"
        "「上位版 Colab GPU」は骨格検出が精密な代わりに"
        "数分〜10分ほどかかり、スコアは通常版と直接比較できない"
        "場合があります。\n\n"
        "ここ（📌-はじめに）と🎯-form-inbox は受付専用です。"
        "解析は専用チャンネルの中で行うので、"
        "共有チャンネルが結果で埋まることはありません。\n"
        "詳しくは `/help`、成績は `/mystats`、"
        "お手本は `/pro`、クイズは `/quiz`。",
        [_PRIVATE_BUTTON,
         _button("help:quiz", "🧠 クイズ", 2)]),
    "form_inbox": _panel(
        "🎯 解析受付 — まず自分専用チャンネルを作ろう",
        "ここは受付専用チャンネルです。"
        "ここで `/analyze` を実行しても解析は始まりません"
        "（結果でチャンネルが埋まらないため）。\n\n"
        "**手順は3ステップだけ**\n"
        "① 下のボタンで🔒自分専用チャンネルを作る\n"
        "② その中でジャンルを選んで（任意）、"
        "`/analyze` に動画を添付する（**必須は動画だけ**）\n"
        "③ 数分待つと、骨格動画・スコア・プロ比較・"
        "「今週直す1点」が届きます\n\n"
        "`tier` で解析の版も選べます。省略で通常版（速い）、"
        "「上位版 Colab GPU」は精密な代わりに時間がかかります"
        "（数分〜10分）。\n\n"
        "結果は「📩 DMに送る」「🌐 全体に共有」ボタンで"
        "送ることもできます。使い方は `/help`。",
        [_PRIVATE_BUTTON]),
    "match_iq": _panel(
        "🧠 IQ・試合 — プロ解説と試合分析",
        "試合の判断力を鍛えるチャンネルです。\n\n"
        "・`/iq` — プロの試合動画（YouTube URL）を貼ると、"
        "注目ポイントと次の練習で試す意識を解説します\n"
        "・`/match` — 自分の試合クリップ（60秒以内推奨）を"
        "添付すると、戦術・判断を分析します\n"
        "・`/quiz` — 戦術IQクイズ（4択・解説付き、どこでも可）\n\n"
        "フォーム解析は🎯-form-inbox のボタンから"
        "自分専用チャンネルを作って、その中で `/analyze`。",
        [_button("help:quiz", "🧠 クイズに挑戦", 2),
         _button("help:pro", "🎬 プロお手本", 2)]),
    "growth_log": _panel(
        "📈 記録・共有 — 成績とランキング",
        "上達の記録を見るチャンネルです"
        "（表示は自分だけに見えるものが中心です）。\n\n"
        "・`/mystats` — 自分の解析数・種目別ベスト・直近の推移"
        "（ランキング掲載ON/OFF、記録の全削除もここから）\n"
        "・`/pb` — 自分の自己ベストTOP5\n"
        "・`/leaderboard` — 全員の種目別ベストTOP5\n"
        "・`/compare` — 同じ種目の直近2本の差分\n"
        "・`/goal` — 目標までの差と到達目安\n"
        "・`/drill` — 弱点軸の今日のメニュー\n"
        "・`/streak` — 14日の継続カレンダー\n"
        "・`/report` — 直近7/28日のレポート\n"
        "・`/today` — 今日やること\n"
        "・`/next` — 次に撮る1本\n"
        "・`/consistency` — スコア安定度\n"
        "・`/forecast` — スコア予測・目標到達目安\n"
        "・`/axis` — 5軸プロフィール\n"
        "・`/plan` — 7日間の練習プラン\n"
        "・`/season` — 月別サマリー ／ `/milestone` — 次の目標\n"
        "・`/calendar` — 28日活動カレンダー ／ `/export` — 直近30本CSV\n"
        "・`/sessions` — 日別セッション ／ `/peak` — ピーク記録 ／ `/volume` — 練習量 ／ `/recovery` — 休み方の目安 ／ `/distribution` — スコア分布 ／ `/weekday` — 曜日別 ／ `/balance` — 種目バランス ／ `/momentum` — 勢い ／ `/hour` — 時間帯別 ／ `/focus` — 弱点集中度 ／ `/grade` — グレード ／ `/records` — 軸別記録 ／ `/improve` — 改善率 ／ `/tags` — タグ集計 ／ `/recent` — 直近10本 ／ `/climb` — ベスト更新履歴 ／ `/dormant` — ブランク種目 ／ `/synergy` — 軸の連動 ／ `/gap` — 撮影間隔 ／ `/outlier` — 外れ値 ／ `/range` — スコア範囲 ／ `/comeback` — ブランク明け ／ `/plateau` — 停滞判定 ／ `/firstlast` — 初回→直近 ／ `/variety` — 種目の多様性 ／ `/percentile` — 自分の位置 ／ `/efficiency` — 伸びの効率 ／ `/heatmap` — 撮影ヒートマップ ／ `/volatility` — 振れ幅 ／ `/bestday` — ベストデー ／ `/axisgap` — 軸ギャップ ／ `/depth` — セッション位置 ／ `/weekend` — 平日vs週末 ／ `/ceiling` — 天井と普段 ／ `/peakwindow` — ピーク期 ／ `/rhythm` — 撮影リズム ／ `/weaktrend` — 弱点軸の推移 ／ `/drought` — ベスト更新からの日数 ／ `/sessionbest` — 日別ベスト ／ `/techgap` — 種目間ギャップ ／ `/quality` — 撮影品質 ／ `/coverage` — 軸カバー率 ／ `/metrics` — 生指標 ／ `/genremix` — ジャンル配分 ／ `/promix` — 比較対象の配分 ／ `/shooting` — シュート指標 ／ `/handmix` — 利き手内訳 ／ `/tagrate` — タグ付け率 ／ `/prouse` — 比較したプロ ／ `/detecttrend` — 検出率の推移 ／ `/archive` — アーカイブ完全度 ／ `/strongtrend` — 強み軸の推移 ／ `/techtrend` — 種目別の推移 ／ `/conftrend` — 信頼度の推移 ／ `/topclips` — トップクリップ ／ `/floortrend` — 床の推移 ／ `/lowclips` — 低得点クリップ ／ `/genretrend` — ジャンル別の推移 ／ `/recentbest` — 直近ベスト ／ `/tagperf` — タグ有無の点差 ／ `/handperf` — 利き手別の点差 ／ `/mirrorperf` — 反転有無の点差 ／ `/voltrend` — 撮影ペースの推移 ／ `/consisttrend` — ばらつきの推移\n"
        "・`/warmup` — 撮影前5分ウォームアップ\n"
        "・`/badge` — 実績バッジ\n"
        "・`/checklist` — 撮影前チェック（どこでも可）\n\n"
        "毎週日曜21時ごろ、週間サマリー（推移グラフ・"
        "自己ベスト更新）がここに投稿されます。\n"
        "🌐-みんなの共有 には、結果画面の「全体に共有」ボタンで"
        "共有された解析が集まります。",
        [_button("help:pb", "🏆 自己ベスト", 2)]),
    "admin": _panel(
        "🛠️ 管理者パネル",
        "管理者専用チャンネルです。\n\n"
        "・`/admin` — プロお手本動画の一覧／追加／編集／削除、"
        "利用統計、メンテナンスモードの状態確認\n"
        "・メンテナンス開始／解除は Cloudflare Worker の変数 "
        "`MAINTENANCE_MESSAGE` で切り替え（設定すると新規解析を"
        "止め、管理者だけ通ります）\n"
        "・☁️-colab-queue は密集した試合映像など、"
        "Colabで精密解析する動画の置き場です。\n\n"
        "通常の解析は🎯-form-inbox から自分専用チャンネルを"
        "作って、その中で `/analyze`。"),
    "verify": _panel(
        "✅ 認証 — まずここで認証しよう",
        "Hockey Lab へようこそ！荒らし防止のため、認証が済むまで"
        "他のチャンネルは見えません。\n\n"
        "**下の「✅ 認証する」ボタンを押すだけ**で認証が完了し、"
        "全チャンネルが見えるようになります。\n\n"
        "・動画の解析は自分専用チャンネルの中で行います"
        "（🎯-form-inbox のボタンから作成）\n"
        "・他の人の結果や記録を荒らす行為は禁止です\n"
        "・困ったら `/help` で使い方が見られます\n\n"
        "すでに認証済みの人は、押しても「認証済み」と"
        "表示されるだけなので大丈夫です。",
        [_button("panel:verify", "✅ 認証する", 3)]),
    "pro_forum": _panel(
        "🎬 プロ動画フォーラム — お手本の使い方",
        "プロのお手本動画を種目別に見る場所です。\n\n"
        "・`/pro` — お手本リスト（ジャンル/種目で絞り込み可）\n"
        "・解析時に比べる相手は自動/お手本リスト/自前動画から選べます\n"
        "・結果画面の「🎬 比較対象を変更」で後から切替もできます\n"
        "・良いプロ動画を見つけたら管理者へ。`/admin` から"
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
