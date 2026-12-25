#!/usr/bin/env bash
# Commit data files back to main without losing them to push races.
# Usage: bash bot/commit_back.sh "<message>" <path> [path...]
#
# - If bot/data/history.json is among the paths, entries are first merged
#   (union by entry id) with the latest origin/main version, so a history
#   appended by another run is never overwritten.
# - Push is retried with `pull --rebase` up to 5 times.
# Data-writing workflows also share one concurrency group
# (discord-data-write), so races should be rare in the first place.
set -euo pipefail

message="$1"; shift
git config user.name "hockeymotion-bot"
git config user.email "bot@users.noreply.github.com"

for path in "$@"; do
  if [ "$path" = "bot/data/history.json" ]; then
    git fetch origin main --quiet || true
    if git cat-file -e origin/main:bot/data/history.json 2>/dev/null; then
      git show origin/main:bot/data/history.json > /tmp/history_remote.json
      python3 bot/merge_history.py /tmp/history_remote.json bot/data/history.json
    fi
  fi
done

git add "$@"
if git diff --cached --quiet; then
  echo "no data changes to commit"
  exit 0
fi
git commit -m "$message"

for attempt in 1 2 3 4 5; do
  if git push origin HEAD:main; then
    echo "pushed (attempt $attempt)"
    exit 0
  fi
  echo "push rejected, rebasing on origin/main (attempt $attempt)"
  git fetch origin main
  if ! git rebase origin/main; then
    git rebase --abort || true
    sleep $((attempt * 3))
  fi
done
echo "ERROR: could not push data commit after 5 attempts" >&2
exit 1
