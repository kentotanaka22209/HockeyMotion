"""SQLite history: numeric scores only, no videos."""
from __future__ import annotations

import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, Optional


class Store:
    def __init__(self, path: Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self.db = sqlite3.connect(str(path), check_same_thread=False)
        self.db.row_factory = sqlite3.Row
        self.db.execute("""CREATE TABLE IF NOT EXISTS analyses (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            created_at TEXT NOT NULL,
            technique TEXT NOT NULL,
            overall INTEGER NOT NULL,
            axes_json TEXT NOT NULL,
            summary_json TEXT NOT NULL,
            message_url TEXT
        )""")
        self.db.commit()

    def add(self, doc: Dict, message_url: Optional[str] = None) -> int:
        cur = self.db.execute(
            "INSERT INTO analyses (created_at, technique, overall, axes_json, summary_json, message_url)"
            " VALUES (?, ?, ?, ?, ?, ?)",
            (datetime.now(timezone.utc).isoformat(), doc["meta"]["technique"],
             doc["scores"]["overall"], json.dumps(doc["scores"]["axes"]),
             json.dumps(doc["summary"]), message_url))
        self.db.commit()
        return int(cur.lastrowid)

    def set_message_url(self, row_id: int, url: str):
        self.db.execute("UPDATE analyses SET message_url = ? WHERE id = ?", (url, row_id))
        self.db.commit()

    def best(self, technique: str, exclude_id: Optional[int] = None) -> Optional[Dict]:
        q = "SELECT * FROM analyses WHERE technique = ?"
        args: list = [technique]
        if exclude_id is not None:
            q += " AND id != ?"; args.append(exclude_id)
        row = self.db.execute(q + " ORDER BY overall DESC LIMIT 1", args).fetchone()
        return dict(row) if row else None

    def recent(self, limit: int = 10) -> list:
        rows = self.db.execute(
            "SELECT * FROM analyses ORDER BY id DESC LIMIT ?", (limit,)).fetchall()
        return [dict(r) for r in rows]
