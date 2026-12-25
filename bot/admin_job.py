"""Admin pro-library add/edit/delete, run by GitHub Actions (admin.yml).

The Worker used to update shared/pro_library/manifest.json through the
GitHub Contents API with its GH_TOKEN, but that fine-grained PAT only has
Actions permissions, so the PUT returned 403 and /admin add never worked.
Now the Worker only dispatches this job; the workflow's GITHUB_TOKEN
(permissions: contents: write) commits the manifest change, and the
result is reported back by editing the admin's ephemeral message.

Inputs (env, set by the workflow): JOB_ACTION (add|edit|delete),
JOB_PRO_ID, JOB_TITLE, JOB_URL, JOB_GENRE, JOB_DESCRIPTION,
JOB_APPLICATION_ID, JOB_INTERACTION_TOKEN.
MANIFEST_PATH overrides the manifest location (tests).
"""
from __future__ import annotations

import json
import os
import sys
try:
    import security as _sec
except ImportError:  # pragma: no cover
    _sec = None
import time
from pathlib import Path
from typing import Dict, Optional, Tuple

import requests

API = "https://discord.com/api/v10"
ROOT = Path(__file__).resolve().parent.parent
DEFAULT_MANIFEST = ROOT / "shared" / "pro_library" / "manifest.json"
GENRE_TECHNIQUE = {"skate": "forward_stride", "handling": "stickhandling",
                   "skate_handling": "stickhandling", "shooting": "wrist_shot",
                   "passing": "sweep_pass"}


def load_manifest(path: Path) -> Dict:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def save_manifest(manifest: Dict, path: Path) -> None:
    Path(path).write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8")


def _valid_url(url: str) -> bool:
    from urllib.parse import urlparse
    try:
        u = urlparse(url)
    except ValueError:
        return False
    return u.scheme == "https" and bool(u.hostname) and len(url) <= 500


def _clean(text: str, limit: int) -> str:
    # Cap length and neutralize mention/markdown injection in titles.
    return (text or "").strip().replace("@", "@\u200b")[:limit]


def _genre(value: str) -> str:
    return value if value in GENRE_TECHNIQUE else "auto"


def add_template(manifest: Dict, fields: Dict) -> Tuple[bool, str]:
    genre = _genre((fields.get("genre") or "").strip())
    pro_id = (fields.get("id") or "").strip() or \
        "pro_custom_" + format(int(time.time() * 1000), "x")
    if any(t.get("id") == pro_id for t in manifest["templates"]):
        return False, f"id `{pro_id}` は既に存在します。"
    title = _clean(fields.get("title") or "", 80)
    url = (fields.get("url") or "").strip()
    if not title or not url:
        return False, "タイトルと動画URLは必須です。"
    if not _valid_url(url):
        return False, "動画URLはhttps://で始まるURLにしてください。"
    manifest["templates"].append({
        "id": pro_id, "title": title,
        "subtitle": _clean(fields.get("description") or "", 200),
        "technique": GENRE_TECHNIQUE.get(genre, "stickhandling"),
        "genre": genre, "camera_angle": "front", "surface": "ice",
        "video_file": "", "video_url": url, "overall_score": None,
        "attribution": "管理者追加（外部URL、実ファイル未取り込み）",
    })
    return True, f"➕ プロ動画を追加しました: **{title}** (id: `{pro_id}`)。/pro に反映されます。"


def edit_template(manifest: Dict, fields: Dict) -> Tuple[bool, str]:
    """Blank fields keep their current values."""
    pro_id = (fields.get("id") or "").strip()
    target = next((t for t in manifest["templates"] if t.get("id") == pro_id), None)
    if target is None:
        return False, f"id `{pro_id}` は見つかりませんでした。一覧でidを確認してください。"
    changed = []
    title = _clean(fields.get("title") or "", 80)
    if title:
        target["title"] = title; changed.append("タイトル")
    url = (fields.get("url") or "").strip()
    if url:
        if not _valid_url(url):
            return False, "動画URLはhttps://で始まるURLにしてください。"
        target["video_url"] = url; changed.append("動画URL")
    genre = (fields.get("genre") or "").strip()
    if genre:
        if genre not in GENRE_TECHNIQUE:
            return False, (f"ジャンル `{genre}` は不正です"
                           "（skate/handling/skate_handling/shooting/passing）。")
        target["genre"] = genre
        target["technique"] = GENRE_TECHNIQUE[genre]
        changed.append("ジャンル")
    description = _clean(fields.get("description") or "", 200)
    if description:
        target["subtitle"] = description; changed.append("説明")
    if not changed:
        return False, "変更項目がありません（空欄は現状維持です）。"
    return True, (f"✏️ 編集しました: **{target['title']}** (id: `{pro_id}`) "
                  f"— {'・'.join(changed)} を更新。/pro に反映されます。")


def delete_template(manifest: Dict, fields: Dict) -> Tuple[bool, str]:
    pro_id = (fields.get("id") or "").strip()
    for i, t in enumerate(manifest["templates"]):
        if t.get("id") == pro_id:
            removed = manifest["templates"].pop(i)
            return True, f"🗑️ 削除しました: **{removed['title']}** (`{pro_id}`)"
    return False, f"id `{pro_id}` は見つかりませんでした。"


ACTIONS = {"add": add_template, "edit": edit_template, "delete": delete_template}


def edit_original(application_id: str, token: str, content: str,
                  channel_id: str = "") -> None:
    # Fallback channel (admin panel channel) via env when token expired.
    from interaction_notify import edit_original as _edit
    _edit(application_id, token, content,
          channel_id or os.environ.get("JOB_CHANNEL_ID", ""))


def main(env: Optional[Dict] = None) -> int:
    env = os.environ if env is None else env
    action = (env.get("JOB_ACTION") or "").strip()
    app_id = env.get("JOB_APPLICATION_ID", "")
    token = env.get("JOB_INTERACTION_TOKEN", "")
    fields = {"id": env.get("JOB_PRO_ID", ""), "title": env.get("JOB_TITLE", ""),
              "url": env.get("JOB_URL", ""), "genre": env.get("JOB_GENRE", ""),
              "description": env.get("JOB_DESCRIPTION", "")}
    path = Path(env.get("MANIFEST_PATH") or DEFAULT_MANIFEST)
    try:
        if action not in ACTIONS:
            raise ValueError(f"unknown action: {action!r}")
        manifest = load_manifest(path)
        ok, message = ACTIONS[action](manifest, fields)
        if ok:
            save_manifest(manifest, path)
    except Exception as exc:
        edit_original(app_id, token, f"❌ 管理者操作に失敗しました: {str(exc)[:400]}")
        Path(os.environ.get("HM_NOTIFIED_FILE", "/tmp/hm_notified")).write_text("1")
        print(f"admin job failed: {_sec.redact(exc) if _sec else exc}", file=sys.stderr)
        return 1
    edit_original(app_id, token, message if ok else f"❌ {message}")
    print(message)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
