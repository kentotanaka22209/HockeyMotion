#!/usr/bin/env bash
# Fast, resilient system-deps install for GitHub Actions.
# Root cause of 2026-12-25 hang: apt mirror crawl (85 pkgs/128MB,
# fonts-noto-cjk bulk) hit the 10-min job timeout. Fixes:
#  - skip packages already on the runner (ffmpeg/libGL usually are)
#  - Japanese font = single cached OTF (~16MB) instead of
#    fonts-noto-cjk (~100MB+); HM_FONT_PATH points render/weekly at it
#  - apt retries + per-command timeout so a slow mirror fails fast
#    and the job can still proceed when deps are non-critical
# Usage: bash bot/ci_install.sh [ffmpeg] [egl] [font]
set -u
want_ffmpeg=0; want_egl=0; want_font=0
for a in "$@"; do
  case "$a" in
    ffmpeg) want_ffmpeg=1 ;;
    egl) want_egl=1 ;;
    font) want_font=1 ;;
  esac
done

pkgs=""
if [ "$want_ffmpeg" = 1 ] && ! command -v ffmpeg >/dev/null 2>&1; then
  pkgs="$pkgs ffmpeg"
fi
if [ "$want_egl" = 1 ]; then
  ldconfig -p 2>/dev/null | grep -q "libEGL.so.1" || pkgs="$pkgs libegl1 libgles2"
  ldconfig -p 2>/dev/null | grep -q "libGL.so.1" || pkgs="$pkgs libgl1"
fi

if [ -n "$pkgs" ]; then
  echo "Installing missing system packages:$pkgs"
  export DEBIAN_FRONTEND=noninteractive
  APT_OPTS="-o Acquire::Retries=3 -o Acquire::http::Timeout=30 -o Acquire::https::Timeout=30"
  # shellcheck disable=SC2086
  timeout 240 sudo apt-get update $APT_OPTS || echo "::warning::apt-get update slow/failed, trying install anyway"
  # shellcheck disable=SC2086
  timeout 300 sudo apt-get install -y --no-install-recommends $APT_OPTS $pkgs \
    || echo "::warning::apt install failed for:$pkgs (continuing; job may still work)"
else
  echo "System packages already present, skipping apt."
fi

if [ "$want_font" = 1 ]; then
  FONT_DIR="$HOME/.cache/hm-font"
  FONT_FILE="$FONT_DIR/NotoSansCJKjp-Regular.otf"
  mkdir -p "$FONT_DIR"
  if [ ! -s "$FONT_FILE" ]; then
    echo "Downloading single Japanese font (cached by Actions cache)..."
    timeout 120 curl -fsSL --retry 3 -o "$FONT_FILE.tmp" \
      "https://github.com/notofonts/noto-cjk/raw/main/Sans/OTF/Japanese/NotoSansCJKjp-Regular.otf" \
      && mv "$FONT_FILE.tmp" "$FONT_FILE" \
      || { rm -f "$FONT_FILE.tmp"; echo "::warning::font download failed, falling back to system fonts"; }
  fi
  if [ -s "$FONT_FILE" ] && [ -n "${GITHUB_ENV:-}" ]; then
    echo "HM_FONT_PATH=$FONT_FILE" >> "$GITHUB_ENV"
  fi
fi
exit 0
