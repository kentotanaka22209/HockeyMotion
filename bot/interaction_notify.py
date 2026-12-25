"""Edit the deferred interaction response, with a Bot-token fallback.

Interaction tokens expire after 15 minutes; a long queue can outlive
them. When editing @original fails with 401/404 (expired/unknown
token), post the completion note directly to the channel with the
Bot token so the user still hears the result.
"""
from __future__ import annotations

import os
import sys
try:
    import security as _sec
except ImportError:  # pragma: no cover
    _sec = None
from typing import Optional

import requests

API = "https://discord.com/api/v10"


def _bot_auth() -> Optional[str]:
    token = os.environ.get("DISCORD_TOKEN", "").strip()
    if not token:
        return None
    return token if token.lower().startswith("bot ") else f"Bot {token}"


def edit_original(application_id: str, interaction_token: str, content: str,
                  channel_id: str = "") -> bool:
    """Returns True when the user was notified (edit or fallback post)."""
    if application_id and interaction_token:
        try:
            resp = requests.patch(
                f"{API}/webhooks/{application_id}/{interaction_token}"
                "/messages/@original",
                json={"content": content[:2000]}, timeout=30)
        except Exception as exc:  # network error: try fallback below
            print(f"edit @original error: {_sec.redact(exc) if _sec else exc}", file=sys.stderr)
            resp = None
        if resp is not None and resp.ok:
            return True
        if resp is not None and resp.status_code not in (401, 404):
            print(f"edit @original failed {resp.status_code}: "
                  f"{resp.text[:200]}", file=sys.stderr)
            return False
        # 401/404: token expired or unknown -> Bot-token fallback.
    auth = _bot_auth()
    if channel_id and auth:
        try:
            resp = requests.post(
                f"{API}/channels/{channel_id}/messages",
                headers={"Authorization": auth},
                json={"content": content[:2000]}, timeout=30)
            if resp.ok:
                return True
            print(f"fallback post failed {resp.status_code}: "
                  f"{resp.text[:200]}", file=sys.stderr)
        except Exception as exc:
            print(f"fallback post error: {_sec.redact(exc) if _sec else exc}", file=sys.stderr)
    return False
