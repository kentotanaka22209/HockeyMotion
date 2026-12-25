#!/usr/bin/env bash
# Commit data files back to main without losing them to push races.
# Usage: bash bot/commit_back.sh "<message>" <path> [path...]
#
# - If bot/data/history.json is among the paths, entries are first merged
#   (union by entry id) with the latest origin/main version, so a history
#   appended by another run is never overwritten.
# - HM_SKIP_MERGE=1 skips the union merge (delete-my-data: merging
#   would resurrect the entries the user just deleted).
# - Push is retried with `pull --rebase` up to 5 times.
# Data-writing workflows also share one concurrency group
# (discord-data-write), so races should be rare in the first place.
set -euo pipefail

message="$1"; shift
git config user.name "hockeymotion-bot"
git config user.email "bot@users.noreply.github.com"

for path in "$@"; do
  if [ "${HM_SKIP_MERGE:-}" != "1" ] && { [ "$path" = "bot/data/history.json" ] || [ "$path" = "bot/data/quiz_scores.json" ] || [ "$path" = "bot/data/failed_jobs.json" ]; }; then
    git fetch origin main --quiet || true
    if git cat-file -e "origin/main:$path" 2>/dev/null; then
      git show "origin/main:$path" > /tmp/data_remote.json
      python3 bot/merge_history.py /tmp/data_remote.json "$path"
    fi
  fi
done

existing=()
for path in "$@"; do
  [ -e "$path" ] && existing+=("$path")
done
if [ "${#existing[@]}" -eq 0 ]; then
  echo "no data files exist yet; nothing to commit"
  exit 0
fi
git add "${existing[@]}"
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
