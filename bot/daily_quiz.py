"""Daily IQ quiz post to #match-iq (buttons reuse quiz:ans handler).
Deterministic by JST date so reruns same day post same question.
  python bot/daily_quiz.py --dry-run
Env: DISCORD_TOKEN, MATCH_IQ_CHANNEL_ID (default known channel)."""
from __future__ import annotations
import argparse, hashlib, json, os, sys
from datetime import datetime, timedelta, timezone
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parent))
CHANNEL = os.environ.get("MATCH_IQ_CHANNEL_ID", "1585889368088911916")

def pick_question(questions, day: str):
    idx = int(hashlib.sha256(day.encode()).hexdigest(), 16) % len(questions)
    return questions[idx]

def payload(q, day: str):
    lines = [f"## 🧠 今日のIQクイズ（{day}）", f"**{q['question']}**", ""]
    lines += [f"{'ABCD'[i]}. {c}" for i, c in enumerate(q["choices"])]
    lines.append("\nボタンで回答（自分だけに解説表示・記録されます）")
    return {"content": "\n".join(lines),
            "components": [{"type": 1, "components": [
                {"type": 2, "style": 2, "label": "ABCD"[i],
                 "custom_id": f"quiz:ans:{q['id']}:{i}"}
                for i in range(len(q["choices"]))]}]}

def main(argv=None) -> int:
    p = argparse.ArgumentParser(); p.add_argument("--dry-run", action="store_true")
    args = p.parse_args(argv)
    qs = json.loads((Path(__file__).parent / "quiz.json")
                    .read_text(encoding="utf-8"))["questions"]
    day = datetime.now(timezone(timedelta(hours=9))).strftime("%Y-%m-%d")
    body = payload(pick_question(qs, day), day)
    if args.dry_run:
        print(json.dumps(body, ensure_ascii=False)); return 0
    import requests
    token = os.environ.get("DISCORD_TOKEN", "")
    if token and not token.lower().startswith("bot "):
        token = "Bot " + token
    r = requests.post(f"https://discord.com/api/v10/channels/{CHANNEL}/messages",
                      json=body, headers={"Authorization": token}, timeout=30)
    print(f"daily quiz -> {r.status_code}")
    return 0 if r.ok else 1

if __name__ == "__main__":
    raise SystemExit(main())
