"""Weekly growth summary: matplotlib trend PNG + summary embed -> #growth-log.

Run by .github/workflows/weekly.yml (Sun 12:00 UTC = 21:00 JST).
  python weekly.py --dry-run [--history path] [--out-dir dir]
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Dict, List

sys.path.insert(0, str(Path(__file__).resolve().parent))
import history as hist

GROWTH_CHANNEL_ID = os.environ.get("GROWTH_CHANNEL_ID", "1585889371859722421")
COLOR_BLUE = 0x38BDF8
TECH_LABELS = {"forward_stride": "フォワードストライド", "crossover": "クロスオーバー",
               "stickhandling": "スティックハンドリング", "wrist_shot": "リストショット",
               "slap_shot": "スラップショット", "sweep_pass": "スイープパス"}


def _parse_ts(ts: str) -> datetime:
    dt = datetime.fromisoformat(str(ts).replace("Z", "+00:00"))
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def trend_stats(entries: List[Dict]) -> Dict:
    """avg / recent-vs-previous delta / streak days for graph embed."""
    rows = sorted(entries, key=lambda e: e["ts"])
    scores = [e["overall"] for e in rows]
    avg = round(sum(scores) / len(scores)) if scores else 0
    recent = scores[-3:]; prev = scores[-6:-3]
    delta = (round(sum(recent)/len(recent) - sum(prev)/len(prev))
             if prev else None)
    days = sorted({_parse_ts(e["ts"]).date() for e in rows}, reverse=True)
    streak = 0
    for i, d in enumerate(days):
        if i == 0 or (days[i-1] - d).days == 1:
            streak += 1
        else:
            break
    return {"count": len(rows), "avg": avg, "delta": delta,
            "streak_days": streak,
            "best": max(scores) if scores else 0}


def chart(entries: List[Dict], dst: Path) -> Path:
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.dates as mdates
    import matplotlib.pyplot as plt
    from matplotlib import font_manager
    for p in ((os.environ.get("HM_FONT_PATH") or ""),
              "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
              "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc"):
        if p and Path(p).is_file():
            font_manager.fontManager.addfont(p)
            plt.rcParams["font.family"] = font_manager.FontProperties(fname=p).get_name()
            break
    fig, ax = plt.subplots(figsize=(10, 5.2), dpi=130)
    fig.patch.set_facecolor("#0d121c"); ax.set_facecolor("#0d121c")
    by_tech: Dict[str, list] = {}
    for e in entries:
        by_tech.setdefault(e["technique"], []).append(e)
    for tech, rows in sorted(by_tech.items()):
        rows = sorted(rows, key=lambda e: e["ts"])
        ax.plot([_parse_ts(e["ts"]) for e in rows], [e["overall"] for e in rows],
                marker="o", linewidth=2, label=TECH_LABELS.get(tech, tech))
    rows_all = sorted(entries, key=lambda e: e["ts"])
    if len(rows_all) >= 3:
        ma = [sum(e["overall"] for e in rows_all[max(0,i-2):i+1]) /
              len(rows_all[max(0,i-2):i+1]) for i in range(len(rows_all))]
        ax.plot([_parse_ts(e["ts"]) for e in rows_all], ma, color="#facc15",
                linewidth=2.5, linestyle="--", label="直近3本平均")
    if rows_all:
        best = max(rows_all, key=lambda e: e["overall"])
        ax.annotate(f"ベスト {best['overall']}点",
                    (_parse_ts(best["ts"]), best["overall"]),
                    color="#34d399", fontsize=10,
                    xytext=(6, 8), textcoords="offset points")
    ax.set_ylim(0, 105); ax.set_ylabel("総合スコア", color="#f1f5f9")
    ax.set_title("HockeyMotion 成長グラフ", color="#f1f5f9", fontsize=15)
    ax.tick_params(colors="#94a3b8")
    for s in ax.spines.values():
        s.set_color("#334155")
    ax.grid(color="#334155", alpha=0.4)
    ax.xaxis.set_major_formatter(mdates.DateFormatter("%m/%d"))
    if by_tech:
        leg = ax.legend(facecolor="#0d121c", edgecolor="#334155", fontsize=9)
        for t in leg.get_texts():
            t.set_color("#f1f5f9")
    fig.tight_layout(); fig.savefig(dst, facecolor=fig.get_facecolor())
    plt.close(fig)
    return dst



AXIS_LABELS = {"stance": "姿勢・膝", "rom_power": "可動・移動",
               "vision": "視野", "tempo_release": "テンポ・リリース",
               "stability": "安定・対称"}


def weekly_insights(entries, now):
    """Week-over-week delta, weakest axis, busiest weekday, next goal."""
    def avg(rows):
        return round(sum(e["overall"] for e in rows) / len(rows)) if rows else None
    week = [e for e in entries if _parse_ts(e["ts"]) >= now - timedelta(days=7)]
    prev = [e for e in entries
            if now - timedelta(days=14) <= _parse_ts(e["ts"]) < now - timedelta(days=7)]
    lines = []
    if week and prev:
        d = avg(week) - avg(prev)
        lines.append(f"📊 前週比: 平均 {avg(prev)}点 → **{avg(week)}点**"
                     f"（{d:+d}点・今週{len(week)}本/先週{len(prev)}本）")
    elif week:
        lines.append(f"📊 今週の平均: **{avg(week)}点**（{len(week)}本）")
    axis_rows = [e for e in week if e.get("axes")]
    if axis_rows:
        means = {}
        for ax in AXIS_LABELS:
            vals = [e["axes"][ax] for e in axis_rows if e["axes"].get(ax) is not None]
            if vals:
                means[ax] = sum(vals) / len(vals)
        weak, strong = min(means, key=means.get), max(means, key=means.get)
        lines.append(f"🎯 今週の弱点軸: **{AXIS_LABELS[weak]}**（平均{means[weak]:.0f}点）"
                     f" / 強み: {AXIS_LABELS[strong]}（{means[strong]:.0f}点）")
        lines.append(f"📌 来週の目標: {AXIS_LABELS[weak]}を+5点"
                     f"（{means[weak]:.0f}→{means[weak]+5:.0f}点）。"
                     "解析前にその軸だけ意識して1本撮ろう")
    if week:
        from collections import Counter
        wd = Counter(_parse_ts(e["ts"]).weekday() for e in week)
        names = "月火水木金土日"
        lines.append("🗓️ 曜日別: " + " ".join(
            f"{names[d]}{wd.get(d, 0)}" for d in range(7)))
        tags = Counter(t for e in week for t in (e.get("tags") or []))
        if tags:
            lines.append("🏷️ 今週のタグ: " + " ".join(
                f"#{t}×{n}" for t, n in tags.most_common(5)))
    return lines

def summary_text(entries: List[Dict], now: datetime,
                 quiz_entries: List[Dict] = None,
                 opted_out_ids=None) -> str:
    week = [e for e in entries if _parse_ts(e["ts"]) >= now - timedelta(days=7)]
    lines = [f"今週の解析: **{len(week)}本**（全期間 {len(entries)}本）"]
    for tech in sorted({e["technique"] for e in entries}):
        rows = [e for e in entries if e["technique"] == tech]
        wrows = [e for e in week if e["technique"] == tech]
        best = max(rows, key=lambda e: e["overall"])
        line = f"- {TECH_LABELS.get(tech, tech)}: 自己ベスト {best['overall']}点"
        if wrows:
            line += f" / 今週 {len(wrows)}本・最高 {max(e['overall'] for e in wrows)}点"
        lines.append(line)
    lines.extend(weekly_insights(entries, now))
    if not week:
        lines.append("今週は解析なし。動画1本投げてみよう。")
    # Leaderboard snapshot: best score per technique across all users.
    board = []
    for tech in sorted({e["technique"] for e in entries}):
        rows = [e for e in entries if e["technique"] == tech and e.get("user_id")
                and e["user_id"] not in (opted_out_ids or set())]
        if rows:
            best = max(rows, key=lambda e: e["overall"])
            board.append(f"{TECH_LABELS.get(tech, tech)} <@{best['user_id']}> "
                         f"{best['overall']}点")
    if board:
        lines.append("🏆 リーダーボード: " + " / ".join(board))
    # Quiz activity this week (bot/data/quiz_scores.json, if present).
    if quiz_entries:
        qweek = [e for e in quiz_entries
                 if _parse_ts(e["ts"]) >= now - timedelta(days=7)]
        if qweek:
            correct = sum(1 for e in qweek if e.get("correct"))
            lines.append(f"🧠 今週のクイズ: {len(qweek)}問・正解{correct}問"
                         f"（正答率 {correct / len(qweek):.0%}）")
            by_user: Dict[str, list] = {}
            for e in qweek:
                if e.get("user_id"):
                    by_user.setdefault(e["user_id"], []).append(e)
            if by_user:
                top_user, top_rows = max(
                    by_user.items(),
                    key=lambda kv: sum(1 for e in kv[1] if e.get("correct")))
                top_correct = sum(1 for e in top_rows if e.get("correct"))
                if top_correct:
                    lines.append(f"🧠 クイズ最多正解: <@{top_user}> "
                                 f"{top_correct}問")
    return "\n".join(lines)


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--dry-run", action="store_true")
    p.add_argument("--history", default=str(hist.DEFAULT_PATH))
    p.add_argument("--quiz-scores", default=str(
        Path(__file__).resolve().parent / "data" / "quiz_scores.json"))
    p.add_argument("--out-dir", default="")
    args = p.parse_args(argv)
    entries = hist.load(Path(args.history))
    out = Path(args.out_dir) if args.out_dir else Path.cwd()
    out.mkdir(parents=True, exist_ok=True)
    png = chart(entries, out / "weekly.png")
    import quiz_scores
    import user_settings
    settings = user_settings.load(
        Path(__file__).resolve().parent / "data" / "user_settings.json")
    text = summary_text(entries, datetime.now(timezone.utc),
                        quiz_scores.load(Path(args.quiz_scores)),
                        user_settings.opted_out_ids(settings))
    embed = {"title": "📈 週間サマリー", "description": text, "color": COLOR_BLUE}
    if args.dry_run:
        print(json.dumps({"png": str(png), "entries": len(entries)}, ensure_ascii=False))
        print(text)
        return 0
    from run_job import post_message
    post_message(GROWTH_CHANNEL_ID, "", [png], embeds=[embed])
    print(f"posted weekly summary ({len(entries)} entries)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
