"""Optional Gemini API hook for /iq and /match. Works without a key by
returning None so callers can explain setup instead of failing."""
from __future__ import annotations

import base64
import json
import os
import urllib.request
from pathlib import Path
import security
from typing import Optional


def _call(parts: list) -> Optional[str]:
    key = os.environ.get("GEMINI_API_KEY")
    if not key:
        return None
    model = security.safe_model_name(os.environ.get("GEMINI_MODEL"))
    req = urllib.request.Request(
        f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
        data=json.dumps({"contents": [{"parts": parts}]}).encode(),
        headers={"Content-Type": "application/json", "x-goog-api-key": key})
    with urllib.request.urlopen(req, timeout=180) as resp:
        data = json.loads(resp.read())
    return data["candidates"][0]["content"]["parts"][0]["text"].strip()


def iq_youtube(url: str, start: Optional[float] = None, end: Optional[float] = None) -> Optional[str]:
    rng = ""
    if start is not None or end is not None:
        rng = f"対象区間は {start or 0:.0f}秒から {end:.0f}秒です。" if end else f"対象は {start:.0f}秒以降です。"
    prompt = (f"次のホッケー動画を戦術・ホッケーIQ視点で解説してください。{rng}"
              "プレー時系列サマリー、注目ポイント3点（視線・フェイク、パスレーン、"
              "ポジショニング、判断のタイミング）、次の氷上で試す意識キュー1つ。"
              "数字と具体的な局面で、日本語で簡潔に。")
    return _call([{"file_data": {"file_uri": url}}, {"text": prompt}])


def match_video(path: Path) -> Optional[str]:
    """Inline base64 video (keep clips short; ~20MB request limit)."""
    data = base64.b64encode(path.read_bytes()).decode()
    prompt = ("自分の試合切り抜きです。戦術・判断（ホッケーIQ）視点で分析してください。"
              "良かった判断、改善できる判断、次の試合で意識するキュー1つ。"
              "局面を秒数で示し、日本語で簡潔に。")
    return _call([{"inline_data": {"mime_type": "video/mp4", "data": data}},
                  {"text": prompt}])
