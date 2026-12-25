"""Weekly snapshot of bot data files into bot/backups/<YYYY-MM-DD>/.

Run by weekly.yml before the summary post; the snapshot is committed
back with commit_back.sh. Keeps the newest 8 dated generations.
Restoring = copy the snapshot file over the data file and commit.

  python backup_data.py [--root DIR] [--date YYYY-MM-DD] [--keep N]
"""
from __future__ import annotations

import argparse
import shutil
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_FILES = {
    "history.json": Path("bot/data/history.json"),
    "quiz_scores.json": Path("bot/data/quiz_scores.json"),
    "failed_jobs.json": Path("bot/data/failed_jobs.json"),
    "user_settings.json": Path("bot/data/user_settings.json"),
    "manifest.json": Path("shared/pro_library/manifest.json"),
}


def backup(root: Path, day: str, keep: int = 8) -> Path:
    dst = root / "bot" / "backups" / day
    dst.mkdir(parents=True, exist_ok=True)
    for name, rel in DATA_FILES.items():
        src = root / rel
        if src.exists():
            shutil.copyfile(src, dst / name)
    generations = sorted(
        (p for p in (root / "bot" / "backups").iterdir() if p.is_dir()),
        key=lambda p: p.name)
    for old in generations[:-keep] if keep > 0 else []:
        shutil.rmtree(old)
    return dst


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--root", default=str(ROOT))
    p.add_argument("--date", default=date.today().isoformat())
    p.add_argument("--keep", type=int, default=8)
    a = p.parse_args()
    print(f"backup written: {backup(Path(a.root), a.date, a.keep)}")
