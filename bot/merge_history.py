"""Merge two history.json files by entry id (union, local wins ties).

Usage: python merge_history.py <remote.json> <local.json>
Writes the merged result back to <local.json>. Used by commit_back.sh so
an analysis history appended elsewhere is never lost on commit-back.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path


def entries(path: str) -> list:
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
        return data.get("entries", []) if isinstance(data, dict) else list(data)
    except Exception:
        return []


def merge(remote: list, local: list) -> list:
    by_id = {}
    for e in remote + local:  # local last: wins on duplicate id
        by_id[e.get("id") or json.dumps(e, sort_keys=True)] = e
    return sorted(by_id.values(), key=lambda e: e.get("ts", ""))


if __name__ == "__main__":
    remote_path, local_path = sys.argv[1], sys.argv[2]
    merged = merge(entries(remote_path), entries(local_path))
    Path(local_path).write_text(
        json.dumps({"entries": merged}, ensure_ascii=False, indent=1),
        encoding="utf-8")
    print(f"history merged: {len(merged)} entries")
