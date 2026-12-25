"""Set the Bot profile (bio + application description) via REST API.

  DISCORD_TOKEN=... python set_profile.py [--dry-run] [--bio "..."]

Notes:
  - Bot user bio: PATCH /users/@me {"bio": ...} (190 chars max).
  - Application description (shown in the app directory / profile):
    PATCH /applications/@me {"description": ...} (400 chars max).
  - Presence/status text ("〜をプレイ中") needs a Gateway connection and
    cannot be set over REST; this serverless bot has no gateway, so the
    bio carries the status line instead.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
from typing import Dict

import requests

API = "https://discord.com/api/v10"

DEFAULT_BIO = (
    "🏒 ホッケー動作解析Bot｜/analyze に動画を投げると骨格・スコア・"
    "プロ比較・改善ドリルを返します。/help で使い方。"
)
DEFAULT_DESCRIPTION = (
    "HockeyMotion: アイスホッケーのフォーム解析Bot。"
    "動画から骨格抽出・100点採点・プロ比較動画・キーフレーム・"
    "弱点ドリル提案を生成。プライベートチャンネル解析、"
    "DM/全体共有、自己ベスト・成長グラフ、戦術IQクイズ付き。"
    "サーバーレス（Cloudflare Workers + GitHub Actions）で完全無料運用。"
)


def profile_payloads(bio: str = DEFAULT_BIO,
                     description: str = DEFAULT_DESCRIPTION) -> Dict[str, Dict]:
    return {
        "/users/@me": {"bio": bio[:190]},
        "/applications/@me": {"description": description[:400]},
    }


def _headers() -> Dict[str, str]:
    token = os.environ.get("DISCORD_TOKEN", "").strip()
    if not token:
        raise RuntimeError("DISCORD_TOKEN env is required")
    if not token.lower().startswith("bot "):
        token = f"Bot {token}"
    return {"Authorization": token}


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--bio", default=DEFAULT_BIO)
    p.add_argument("--description", default=DEFAULT_DESCRIPTION)
    p.add_argument("--dry-run", action="store_true",
                   help="送信せずペイロードを表示するだけ")
    args = p.parse_args(argv)
    payloads = profile_payloads(args.bio, args.description)
    if args.dry_run:
        print(json.dumps(payloads, ensure_ascii=False, indent=2))
        return 0
    for path, body in payloads.items():
        resp = requests.patch(f"{API}{path}", headers=_headers(),
                              json=body, timeout=60)
        print(f"PATCH {path} -> {resp.status_code}")
        if not resp.ok:
            print(resp.text[:300], file=sys.stderr)
            return 1
    print("profile updated")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
