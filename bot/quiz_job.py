"""Record one quiz answer into bot/data/quiz_scores.json.

Run by .github/workflows/quiz.yml (dispatched by the Worker when a
quiz button is answered). Inputs via JOB_* env vars. The workflow
commits the data file back (concurrency group discord-data-write +
merge-on-commit-back, same as history.json).
"""
from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import quiz_scores


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description=__doc__)
    env = os.environ.get
    p.add_argument("--user-id", default=env("JOB_USER_ID", ""))
    p.add_argument("--quiz-id", default=env("JOB_QUIZ_ID", ""))
    p.add_argument("--correct", default=env("JOB_CORRECT", ""))
    p.add_argument("--path", default=env("QUIZ_SCORES_PATH", "")
                   or str(quiz_scores.DEFAULT_PATH))
    args = p.parse_args(argv)
    if not args.quiz_id:
        print("quiz_id がありません", file=sys.stderr)
        return 1
    entry = quiz_scores.record(
        args.user_id, args.quiz_id,
        str(args.correct).lower() in ("1", "true", "yes"),
        Path(args.path))
    print(f"quiz recorded: {entry['quiz_id']} correct={entry['correct']}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
