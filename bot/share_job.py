"""Copy a result message (embeds + attachment files) to another channel/DM.

Dispatched by the Cloudflare Worker via .github/workflows/share.yml when a
user presses 「🌐 全体に共有」or「📩 DMに送る」. The copy re-uploads the actual
files instead of linking to the source thread, so deleting the private
channel afterwards does not break the shared post.

Inputs (env, set by the workflow): JOB_MODE (share|dm), JOB_SOURCE_CHANNEL_ID,
JOB_SOURCE_MESSAGE_ID, JOB_TARGET_CHANNEL_ID (share), JOB_USER_ID (dm),
JOB_ENTRY_REF, JOB_APPLICATION_ID, JOB_INTERACTION_TOKEN.
Secret: DISCORD_TOKEN.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Dict, List, Tuple
from urllib.parse import quote

import requests

API = "https://discord.com/api/v10"
# Discord non-Nitro upload limit is 25MB per message; stay under it.
MAX_TOTAL_BYTES = 24 * 1024 * 1024


def _auth() -> Dict[str, str]:
    token = os.environ.get("DISCORD_TOKEN", "").strip()
    if not token:
        raise RuntimeError("DISCORD_TOKEN env is required")
    if not token.lower().startswith("bot "):
        token = f"Bot {token}"
    return {"Authorization": token}


def _request(method: str, url: str, **kw) -> requests.Response:
    headers = {**_auth(), **kw.pop("headers", {})}
    for attempt in range(3):
        resp = requests.request(method, url, headers=headers, timeout=180, **kw)
        if resp.status_code == 429 and attempt < 2:
            import time
            time.sleep(float(resp.json().get("retry_after", 2)) + 0.5)
            continue
        return resp
    return resp


def fetch_message(channel_id: str, message_id: str) -> Dict:
    resp = _request("GET", f"{API}/channels/{channel_id}/messages/{message_id}")
    if not resp.ok:
        raise RuntimeError(f"元メッセージ取得失敗 {resp.status_code}: {resp.text[:200]}")
    return resp.json()


def download(url: str, dst: Path) -> Path:
    import security
    security.require_discord_cdn_url(url)
    with requests.get(url, stream=True, timeout=300) as resp:
        resp.raise_for_status()
        with open(dst, "wb") as fh:
            for chunk in resp.iter_content(1 << 20):
                fh.write(chunk)
    return dst


def compress_video(src: Path, dst: Path) -> bool:
    """Re-encode a video smaller (854px wide, crf 32). False if no ffmpeg."""
    try:
        subprocess.run(
            ["ffmpeg", "-y", "-i", str(src), "-vf", "scale='min(854,iw)':-2",
             "-c:v", "libx264", "-crf", "32", "-preset", "veryfast",
             "-c:a", "aac", "-b:a", "64k", str(dst)],
            check=True, capture_output=True, timeout=600)
        return dst.exists() and dst.stat().st_size < src.stat().st_size
    except Exception as exc:
        print(f"compress failed for {src.name}: {exc}", file=sys.stderr)
        return False


def prepare_files(attachments: List[Dict], work: Path) -> Tuple[List[Path], List[str]]:
    """Download attachments; compress/exclude to fit the upload limit.

    Returns (files to upload, notes about compressed/excluded files)."""
    files: List[Path] = []
    notes: List[str] = []
    for att in attachments:
        name = Path(att.get("filename") or "file").name
        path = download(att["url"], work / name)
        files.append(path)
    total = sum(p.stat().st_size for p in files)
    if total > MAX_TOTAL_BYTES:
        for i, path in enumerate(files):
            if total <= MAX_TOTAL_BYTES:
                break
            if path.suffix.lower() in (".mp4", ".mov", ".webm"):
                smaller = work / (path.stem + "-small.mp4")
                if compress_video(path, smaller):
                    total -= path.stat().st_size - smaller.stat().st_size
                    notes.append(f"{path.name} は容量制限のため圧縮して添付")
                    files[i] = smaller
    while files and sum(p.stat().st_size for p in files) > MAX_TOTAL_BYTES:
        biggest = max(files, key=lambda p: p.stat().st_size)
        files.remove(biggest)
        notes.append(f"{biggest.name} は容量制限（25MB）のため添付を除外")
    return files, notes


def build_payload(message: Dict, mode: str, user_id: str,
                  notes: List[str]) -> Dict:
    """Copy content/embeds/components verbatim (no link back to source)."""
    content = message.get("content") or ""
    if mode == "share" and user_id:
        content = f"<@{user_id}> さんの解析結果\n" + content
    if notes:
        content = (content + "\n" + "\n".join(f"※ {n}" for n in notes)).strip()
    payload: Dict = {"content": content[:2000]}
    if message.get("embeds"):
        payload["embeds"] = message["embeds"][:10]
    if message.get("components"):
        # Keep DM/share buttons so the copy itself stays actionable even
        # after the original private channel is deleted.
        payload["components"] = message["components"]
    return payload


def post_copy(channel_id: str, payload: Dict, files: List[Path]) -> Dict:
    if files:
        multipart = {f"files[{i}]": (p.name, p.read_bytes())
                     for i, p in enumerate(files)}
        resp = _request("POST", f"{API}/channels/{channel_id}/messages",
                        data={"payload_json": json.dumps(payload)},
                        files=multipart)
    else:
        resp = _request("POST", f"{API}/channels/{channel_id}/messages",
                        json=payload)
    if not resp.ok:
        raise RuntimeError(f"コピー投稿失敗 {resp.status_code}: {resp.text[:300]}")
    return resp.json()


def dm_channel_id(user_id: str) -> str:
    resp = _request("POST", f"{API}/users/@me/channels",
                    json={"recipient_id": user_id})
    if not resp.ok:
        raise RuntimeError(f"DMチャンネル作成失敗 {resp.status_code}: {resp.text[:200]}")
    return resp.json()["id"]


def react(channel_id: str, message_id: str, emoji: str):
    _request("PUT", f"{API}/channels/{channel_id}/messages/{message_id}"
                    f"/reactions/{quote(emoji)}/@me")


def edit_original(application_id: str, token: str, content: str,
                  channel_id: str = ""):
    from interaction_notify import edit_original as _edit
    _edit(application_id, token, content, channel_id)


def main() -> int:
    env = os.environ.get
    mode = env("JOB_MODE", "share")
    src_channel = env("JOB_SOURCE_CHANNEL_ID", "")
    src_message = env("JOB_SOURCE_MESSAGE_ID", "")
    user_id = env("JOB_USER_ID", "")
    app_id, token = env("JOB_APPLICATION_ID", ""), env("JOB_INTERACTION_TOKEN", "")
    try:
        if not src_channel or not src_message:
            raise ValueError("source channel/message id がありません")
        message = fetch_message(src_channel, src_message)
        if mode == "dm":
            if not user_id:
                raise ValueError("user_id がありません")
            target = dm_channel_id(user_id)
        else:
            target = env("JOB_TARGET_CHANNEL_ID", "")
            if not target:
                raise ValueError("target channel id がありません")
        with tempfile.TemporaryDirectory(prefix="hm-share-") as td:
            files, notes = prepare_files(message.get("attachments") or [], Path(td))
            payload = build_payload(message, mode, user_id, notes)
            sent = post_copy(target, payload, files)
        react(src_channel, src_message, "📩" if mode == "dm" else "🌐")
        done = ("📩 DMに結果をコピー送信しました。" if mode == "dm"
                else f"🌐 <#{target}> に結果をコピー共有しました"
                     "（元チャンネルを削除しても残ります）。")
        edit_original(app_id, token, done, src_channel)
        print(json.dumps({"mode": mode, "target": target,
                          "message_id": sent.get("id"), "notes": notes},
                         ensure_ascii=False))
        return 0
    except Exception as exc:
        import security as _sec
        print(f"share job failed: {_sec.redact(exc)}", file=sys.stderr)
        edit_original(app_id, token, f"❌ コピーに失敗しました: {str(exc)[:500]}", src_channel)
        Path(os.environ.get("HM_NOTIFIED_FILE", "/tmp/hm_notified")).write_text("1")
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
