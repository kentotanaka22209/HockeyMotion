#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SITE="$ROOT/_site"

rm -rf "$SITE"
mkdir -p "$SITE"
cp -R "$ROOT/web/." "$SITE/"
mkdir -p "$SITE/shared"
cp -R "$ROOT/shared/." "$SITE/shared/"

# Remove tests directory from deployed site
rm -rf "$SITE/tests"

echo "Staged web site at $SITE"
du -sh "$SITE" "$SITE/shared/pro_library"
