"""Shared safety helpers: URL allowlists, log redaction, duration probe.

Video downloads must only come from Discord's CDN (attachment URLs);
the /iq YouTube URL must be a YouTube host. Anything else is rejected
before any network fetch (SSRF / arbitrary-download guard). Error
messages never echo the offending URL (it may carry signed query
params), and redact() scrubs URLs/tokens from exception text before
it reaches logs or Discord.
"""
from __future__ import annotations

import re
import shutil
import subprocess
from pathlib import Path
from urllib.parse import urlparse

DISCORD_CDN_HOSTS = {"cdn.discordapp.com", "media.discordapp.net"}
YOUTUBE_HOSTS = {"youtube.com", "www.youtube.com", "m.youtube.com",
                 "music.youtube.com", "youtu.be", "www.youtu.be",
                 "youtube-nocookie.com", "www.youtube-nocookie.com"}
MAX_VIDEO_SEC = 60.0


def _host(url: str) -> str:
    try:
        p = urlparse(url or "")
    except ValueError:
        return ""
    if p.scheme != "https":
        return ""
    return (p.hostname or "").lower()


def is_discord_cdn_url(url: str) -> bool:
    return _host(url) in DISCORD_CDN_HOSTS


def is_youtube_url(url: str) -> bool:
    return _host(url) in YOUTUBE_HOSTS


def require_discord_cdn_url(url: str) -> str:
    if not is_discord_cdn_url(url):
        raise ValueError(
            "動画URLが許可されていません。Discordに添付した動画を使ってください。")
    return url


def require_youtube_url(url: str) -> str:
    if not is_youtube_url(url):
        raise ValueError(
            "YouTubeのURLを指定してください（youtube.com / youtu.be）。")
    return url


_URL_RE = re.compile(r"https?://\S+")
_TOKEN_RE = re.compile(r"\b[A-Za-z0-9_-]{24,}\.[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{20,}\b")


def redact(text) -> str:
    """Scrub URLs and token-shaped strings from log/error text."""
    s = _URL_RE.sub("[url]", str(text))
    return _TOKEN_RE.sub("[token]", s)


def probe_duration_sec(path: Path):
    """ffprobe duration in seconds, or None if ffprobe is unavailable."""
    ffprobe = shutil.which("ffprobe")
    if not ffprobe:
        return None
    try:
        out = subprocess.run(
            [ffprobe, "-v", "error", "-show_entries", "format=duration",
             "-of", "csv=p=0", str(path)],
            capture_output=True, text=True, timeout=30)
        return float(out.stdout.strip())
    except (ValueError, subprocess.SubprocessError, OSError):
        return None


def check_duration(path: Path, max_sec: float = MAX_VIDEO_SEC):
    """Reject clips longer than max_sec (analysis uses <=15s anyway);
    unknown duration (no ffprobe) passes and normalize_video still
    hard-cuts to 15s."""
    dur = probe_duration_sec(path)
    if dur is not None and dur > max_sec:
        raise ValueError(
            f"動画が長すぎます（{dur:.0f}秒 > {max_sec:.0f}秒）。"
            "15秒程度のクリップに切り取ってから送ってください"
            "（start/end指定でも可）。")
    return dur
