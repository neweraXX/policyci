#!/usr/bin/env bash
set -eu

files="evidence/published/token-matrix-results.json evidence/published/blend-matrix-results.json evidence/published/blend-extra-results.json"
if ! git rev-parse --verify HEAD >/dev/null 2>&1; then
  echo "skipped: no git history"
  exit 0
fi
for file in $files; do
  line=$(git grep -m1 '"commit"' HEAD -- "$file" || true)
  line=${line##*:}
  line=${line#*commit}
  line=${line#*:}
  line=${line#*\"}
  commit=${line%%\"*}
  if [ -z "$commit" ]; then
    echo "$file: missing run.commit"
    exit 1
  fi
  if ! git merge-base --is-ancestor "$commit" HEAD; then
    echo "$file: prediction commit is not an ancestor of HEAD"
    exit 1
  fi
  if ! git cat-file -e "$commit:configs/experiments.json" 2>/dev/null; then
    echo "$file: plan predates experiments.json"
  elif [ "$(git show "$commit:configs/experiments.json")" != "$(git show HEAD:configs/experiments.json)" ]; then
    echo "$file: experiment plan differs from prediction commit"
    exit 1
  fi
done
