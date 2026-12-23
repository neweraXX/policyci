#!/usr/bin/env bash
# Checks that each published run names a commit that came before it in this history,
# and that the commit already held the same plan (cells, expected labels, error codes).
set -euo pipefail
cd "$(dirname "$0")/.."

if ! git rev-parse --verify -q HEAD >/dev/null; then echo "predictions: skipped, no git history"; exit 0; fi
if [[ $(git rev-parse --is-shallow-repository) == true ]]; then echo "predictions: skipped, shallow clone"; exit 0; fi

old=$(mktemp -d .predictions.XXXXXX)
trap 'rm -rf "$old"' EXIT
for file in evidence/published/*-results.json; do
  commit=$(scripts/noderun.sh node scripts/check-predictions.mjs --commit "$file")
  started_at=$(scripts/noderun.sh node scripts/check-predictions.mjs --started-at "$file")
  if ! git merge-base --is-ancestor "$commit" HEAD 2>/dev/null; then
    echo "FAIL $file: prediction commit '$commit' is not in this history"; exit 1
  fi
  commit_at=$(git show -s --format=%cI "$commit")
  if [[ "$commit_at" > "$started_at" ]]; then
    echo "FAIL $file: prediction commit time $commit_at is after run.started_at $started_at"; exit 1
  fi
  if git cat-file -e "$commit:configs/experiments.json" 2>/dev/null; then
    git show "$commit:configs/experiments.json" > "$old/$(basename "$file")"
  else
    echo "note $file: plan was in runner code at ${commit:0:12}, before configs/experiments.json"
  fi
done
scripts/noderun.sh node scripts/check-predictions.mjs "$old"
