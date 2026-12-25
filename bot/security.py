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
MAX_DOWNLOAD_BYTES = 100 * 1024 * 1024  # matches Worker MAX_VIDEO_BYTES
NO_MENTIONS = {"parse": []}  # user text (filenames/titles) must never ping


def _host(url: str) -> str:
    try:
        p = urlparse(url or "")
    except ValueError:
        return ""
    if p.scheme != "https" or p.username or p.password:
        return ""
    try:
        if p.port not in (None, 443):
            return ""
    except ValueError:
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
_GH_TOKEN_RE = re.compile(r"\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b")
_BEARER_RE = re.compile(r"(?i)\b(Bot|Bearer)\s+[A-Za-z0-9._-]{16,}")
# Google/Gemini API keys and generic key=... query params in errors.
_GOOGLE_KEY_RE = re.compile(r"\bAIza[A-Za-z0-9_-]{20,}\b")
_KEY_PARAM_RE = re.compile(r"(?i)\b(api[_-]?key|access[_-]?token|token)=[^&\s]+")
_JWT_RE = re.compile(r"\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b")
_SK_RE = re.compile(r"\bsk-[A-Za-z0-9_-]{20,}\b")
_AWS_RE = re.compile(r"\b(?:AKIA|ASIA)[A-Z0-9]{16}\b")
_SLACK_RE = re.compile(r"\bxox[baprsce](?:\.xox[baprs])?-[A-Za-z0-9-]{10,}\b")
_PEM_RE = re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----.*?-----END [A-Z ]*PRIVATE KEY-----", re.S)
_WEBHOOK_RE = re.compile(r"webhooks/\d+/[A-Za-z0-9._-]+")
_PASSWORD_RE = re.compile(r"(?i)\b(password|passwd|secret)\s*[:=]\s*\S+")
_AUTH_RE = re.compile(r"(?i)\bauthorization\s*:\s*\S+(?:\s+\S+)?")
_GITLAB_RE = re.compile(r"\bglpat-[A-Za-z0-9_-]{20,}\b")
_NPM_RE = re.compile(r"\bnpm_[A-Za-z0-9]{30,}\b")
_PYPI_RE = re.compile(r"\bpypi-[A-Za-z0-9_-]{20,}\b")
_DSN_RE = re.compile(r"\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp|ftp)://[^\s]+")
_HF_RE = re.compile(r"\bhf_[A-Za-z0-9]{20,}\b")
_STRIPE_RE = re.compile(r"\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}\b")
_TWILIO_RE = re.compile(r"\bSK[0-9a-f]{32}\b")
_SENDGRID_RE = re.compile(r"\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b")
_ANTHROPIC_RE = re.compile(r"\bsk-ant-[A-Za-z0-9_-]{20,}\b")
_XAI_RE = re.compile(r"\bxai-[A-Za-z0-9]{20,}\b")
_OPENAI_PROJ_RE = re.compile(r"\bsk-proj-[A-Za-z0-9_-]{20,}\b")
_SHOPIFY_RE = re.compile(r"\bshp(?:at|ca|pa|ss)_[A-Za-z0-9]{16,}\b")
_SQUARE_RE = re.compile(r"\b(?:sq0atp-[A-Za-z0-9_-]{16,}|EAAA[A-Za-z0-9_-]{20,})\b")
_DISCORD_MFA_RE = re.compile(r"\bmfa\.[A-Za-z0-9_-]{20,}\b")
_COOKIE_RE = re.compile(r"(?i)\b(cookie|set-cookie)\s*:\s*[^\r\n]+")
_TELEGRAM_RE = re.compile(r"\b\d{8,10}:AA[A-Za-z0-9_-]{30,}\b")
_NOTION_RE = re.compile(r"\b(?:secret_|ntn_)[A-Za-z0-9]{20,}\b")
_LINEAR_RE = re.compile(r"\blin_api_[A-Za-z0-9]{20,}\b")
_GOOGLE_OAUTH_RE = re.compile(r"\b(?:GOCSPX-[A-Za-z0-9_-]{20,}|ya29\.[A-Za-z0-9_-]{20,})\b")
_SUPABASE_RE = re.compile(r"\bsbp_[A-Za-z0-9]{20,}\b")
_DIGITALOCEAN_RE = re.compile(r"\bdop_v1_[A-Za-z0-9]{20,}\b")
_FACEBOOK_RE = re.compile(r"\bEAACEdEose0cBA[A-Za-z0-9]{20,}\b")
_RESEND_RE = re.compile(r"\bre_[A-Za-z0-9_]{20,}\b")
_MAILGUN_RE = re.compile(r"\bkey-[0-9a-z]{32}\b")
_PLANETSCALE_RE = re.compile(r"\bpscale_(?:tkn|pw|oauth)_[A-Za-z0-9_-]{20,}\b")
_DOPPLER_RE = re.compile(r"\bdp\.(?:st|pt|sa|scim)\.[A-Za-z0-9_-]{20,}\b")
_VAULT_RE = re.compile(r"\bhv[sb]\.[A-Za-z0-9_-]{20,}\b")
_FIGMA_RE = re.compile(r"\bfigd_[A-Za-z0-9_-]{20,}\b")
_REPLICATE_RE = re.compile(r"\br8_[A-Za-z0-9]{20,}\b")
_PERPLEXITY_RE = re.compile(r"\bpplx-[A-Za-z0-9]{20,}\b")
_GROQ_RE = re.compile(r"\bgsk_[A-Za-z0-9]{20,}\b")
_FIREWORKS_RE = re.compile(r"\bfw_[A-Za-z0-9]{20,}\b")
_PINECONE_RE = re.compile(r"\bpcsk_[A-Za-z0-9_-]{20,}\b")
_LANGSMITH_RE = re.compile(r"\blsv2_[A-Za-z0-9_-]{20,}\b")
_MODAL_RE = re.compile(r"\b(?:ak|as)-[A-Za-z0-9]{20,}\b")
_CEREBRAS_RE = re.compile(r"\bcsk-[A-Za-z0-9]{20,}\b")
_SENTRY_RE = re.compile(r"\bsntrys_[A-Za-z0-9_=-]{20,}\b")
_POSTHOG_RE = re.compile(r"\bph[xc]_[A-Za-z0-9]{20,}\b")
_AXIOM_RE = re.compile(r"\bxaat-[A-Za-z0-9-]{20,}\b")
_OPENROUTER_RE = re.compile(r"\bsk-or-(?:v1-)?[A-Za-z0-9_-]{20,}\b")
_VOYAGE_RE = re.compile(r"\bpa-[A-Za-z0-9_-]{20,}\b")
_JINA_RE = re.compile(r"\bjina_[A-Za-z0-9_-]{20,}\b")
_TAVILY_RE = re.compile(r"\btvly-[A-Za-z0-9_-]{20,}\b")
# ElevenLabs-style sk_<hex> keys (distinct from OpenAI sk-...).
_ELEVENLABS_RE = re.compile(r"\bsk_[0-9a-f]{32,}\b")
# Any scheme://user:password@host credential URL (amqp/ftp/ssh/...);
# http(s) URLs are already scrubbed whole by _URL_RE.
_CRED_URL_RE = re.compile(r"\b([a-z][a-z0-9+.-]*://)[^/\s:@]+:[^/\s@]+@")
_DATABRICKS_RE = re.compile(r"\bdapi[0-9a-f]{32,}\b")
_CLERK_PK_RE = re.compile(r"\bpk_(?:live|test)_[A-Za-z0-9]{16,}\b")
_RUNPOD_RE = re.compile(r"\brpa_[A-Za-z0-9_-]{20,}\b")
_BRAVE_RE = re.compile(r"\bBSA[A-Za-z0-9_-]{20,}\b")
_RENDER_RE = re.compile(r"\brnd_[A-Za-z0-9]{20,}\b")
_FLY_RE = re.compile(r"\b(?:FlyV1\s+\S+|f[om]1_[A-Za-z0-9_-]{20,})")
_DOCKER_RE = re.compile(r"\bdckr_pat_[A-Za-z0-9_-]{20,}\b")
_ONEPASSWORD_RE = re.compile(r"\bops_eyJ[A-Za-z0-9_-]{20,}\b")


def redact(text) -> str:
    """Scrub URLs and token-shaped strings from log/error text."""
    s = _URL_RE.sub("[url]", str(text))
    s = _GH_TOKEN_RE.sub("[token]", s)
    s = _BEARER_RE.sub(r"\1 [token]", s)
    s = _GOOGLE_KEY_RE.sub("[token]", s)
    s = _KEY_PARAM_RE.sub(r"\1=[token]", s)
    s = _JWT_RE.sub("[token]", s)
    s = _SK_RE.sub("[token]", s)
    s = _AWS_RE.sub("[token]", s)
    s = _SLACK_RE.sub("[token]", s)
    s = _PEM_RE.sub("[token]", s)
    s = _GITLAB_RE.sub("[token]", s)
    s = _NPM_RE.sub("[token]", s)
    s = _PYPI_RE.sub("[token]", s)
    s = _DSN_RE.sub("[token]", s)
    s = _HF_RE.sub("[token]", s)
    s = _STRIPE_RE.sub("[token]", s)
    s = _TWILIO_RE.sub("[token]", s)
    s = _SENDGRID_RE.sub("[token]", s)
    s = _ANTHROPIC_RE.sub("[token]", s)
    s = _XAI_RE.sub("[token]", s)
    s = _OPENAI_PROJ_RE.sub("[token]", s)
    s = _SHOPIFY_RE.sub("[token]", s)
    s = _SQUARE_RE.sub("[token]", s)
    s = _DISCORD_MFA_RE.sub("[token]", s)
    s = _COOKIE_RE.sub(r"\1: [token]", s)
    s = _TELEGRAM_RE.sub("[token]", s)
    s = _NOTION_RE.sub("[token]", s)
    s = _LINEAR_RE.sub("[token]", s)
    s = _GOOGLE_OAUTH_RE.sub("[token]", s)
    s = _SUPABASE_RE.sub("[token]", s)
    s = _DIGITALOCEAN_RE.sub("[token]", s)
    s = _FACEBOOK_RE.sub("[token]", s)
    s = _RESEND_RE.sub("[token]", s)
    s = _MAILGUN_RE.sub("[token]", s)
    s = _PLANETSCALE_RE.sub("[token]", s)
    s = _DOPPLER_RE.sub("[token]", s)
    s = _VAULT_RE.sub("[token]", s)
    s = _FIGMA_RE.sub("[token]", s)
    s = _REPLICATE_RE.sub("[token]", s)
    s = _PERPLEXITY_RE.sub("[token]", s)
    s = _GROQ_RE.sub("[token]", s)
    s = _FIREWORKS_RE.sub("[token]", s)
    s = _PINECONE_RE.sub("[token]", s)
    s = _LANGSMITH_RE.sub("[token]", s)
    s = _MODAL_RE.sub("[token]", s)
    s = _CEREBRAS_RE.sub("[token]", s)
    s = _SENTRY_RE.sub("[token]", s)
    s = _POSTHOG_RE.sub("[token]", s)
    s = _AXIOM_RE.sub("[token]", s)
    s = _OPENROUTER_RE.sub("[token]", s)
    s = _VOYAGE_RE.sub("[token]", s)
    s = _JINA_RE.sub("[token]", s)
    s = _TAVILY_RE.sub("[token]", s)
    s = _ELEVENLABS_RE.sub("[token]", s)
    s = _DATABRICKS_RE.sub("[token]", s)
    s = _CLERK_PK_RE.sub("[token]", s)
    s = _RUNPOD_RE.sub("[token]", s)
    s = _BRAVE_RE.sub("[token]", s)
    s = _RENDER_RE.sub("[token]", s)
    s = _FLY_RE.sub("[token]", s)
    s = _DOCKER_RE.sub("[token]", s)
    s = _ONEPASSWORD_RE.sub("[token]", s)
    s = _CRED_URL_RE.sub(r"\1[token]@", s)
    s = _WEBHOOK_RE.sub("webhooks/[token]", s)
    s = _PASSWORD_RE.sub(r"\1=[token]", s)
    s = _AUTH_RE.sub("authorization: [token]", s)
    return _TOKEN_RE.sub("[token]", s)


def download_capped(url: str, dst: Path, max_bytes: int = MAX_DOWNLOAD_BYTES,
                    timeout: int = 300) -> Path:
    """Stream a Discord-CDN URL to dst, aborting past max_bytes.

    The Worker already rejects >100MB attachments, but the job must not
    trust that alone: a swapped/expired CDN object or a direct dispatch
    could otherwise fill the runner disk. Partial files are removed.
    """
    import requests
    require_discord_cdn_url(url)
    dst = Path(dst)
    try:
        with requests.get(url, stream=True, timeout=timeout) as resp:
            # Redirects must stay on the CDN allowlist (SSRF guard):
            # a CDN URL 302ing elsewhere must not be followed blindly.
            final_url=getattr(resp,"url","")
            if isinstance(final_url,str) and final_url and not is_discord_cdn_url(final_url):
                raise ValueError(
                    "動画URLが許可されていません。Discordに添付した動画を使ってください。")
            resp.raise_for_status()
            declared = resp.headers.get("Content-Length")
            if declared and declared.isdigit() and int(declared) > max_bytes:
                raise ValueError(
                    f"動画が大きすぎます（{int(declared)//(1024*1024)}MB > "
                    f"{max_bytes//(1024*1024)}MB）。短く切り取って送ってください。")
            total = 0
            with open(dst, "wb") as fh:
                for chunk in resp.iter_content(1 << 20):
                    total += len(chunk)
                    if total > max_bytes:
                        raise ValueError(
                            "動画が大きすぎます。短く切り取って送ってください。")
                    fh.write(chunk)
    except BaseException:
        dst.unlink(missing_ok=True)
        raise
    return dst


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


def humanize_error(exc) -> str:
    """Map raw exceptions to a short, actionable Japanese message.

    Known user-fixable causes get concrete advice; anything else is a
    generic retry message (details stay in Actions logs, redacted).
    """
    text = str(exc)
    low = text.lower()
    if "長すぎ" in text or "大きすぎ" in text or "許可されていません" in text:
        return text  # already user-facing
    if "404" in text or "not found" in low:
        return ("動画のリンク期限が切れている可能性があります。"
                "動画をもう一度添付して `/analyze` してください。")
    if "timed out" in low or "timeout" in low or "connection" in low:
        return ("通信が不安定で処理が止まりました。"
                "少し待って🔁再試行ボタン、または再アップロードしてください。")
    if "ffmpeg" in low or "invalid data" in low or "moov" in low:
        return ("動画形式を読み取れませんでした。"
                "mp4/movで15秒程度に切り取って送り直してください。")
    if "mediapipe" in low or "landmarker" in low or "libegl" in low:
        return ("解析エンジンの起動に失敗しました（サーバー側の問題）。"
                "時間をおいて再試行してください。")
    if "429" in text or "rate" in low:
        return "混み合っています。数分待って再試行してください。"
    return ("解析中に予期しないエラーが起きました。"
            "🔁再試行ボタンで同じ動画をもう一度試せます。"
            "繰り返す場合は動画を短くして送り直してください。")


_MODEL_RE = re.compile(r"^[A-Za-z0-9._-]{1,64}$")

def safe_model_name(name, default="gemini-2.5-flash") -> str:
    """Env-provided model names go into a URL path; reject anything
    with slashes/query so a bad env var cannot redirect the call."""
    return name if name and _MODEL_RE.match(str(name)) else default
