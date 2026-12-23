#!/usr/bin/env bash
# Each published run must name a commit from this history, dated before the run, that already held
# the same plan (cells, calls, expected labels, error codes). Dates come from git, which is not a trusted clock.
set -euo pipefail
cd "$(dirname "$0")/.."

if ! git rev-parse --verify -q HEAD >/dev/null; then echo "predictions: skipped, no git history"; exit 0; fi
if [[ $(git rev-parse --is-shallow-repository) == true ]]; then echo "predictions: skipped, shallow clone"; exit 0; fi

runs=$(scripts/noderun.sh node scripts/check-predictions.mjs runs)
plans=""
while read -r file commit started; do
  if ! git merge-base --is-ancestor "$commit" HEAD 2>/dev/null; then
    echo "FAIL $file: prediction commit $commit is not in this history"; exit 1
  fi
  if (( $(git show -s --format=%ct "$commit") > started )); then
    echo "FAIL $file: prediction commit $commit is dated after the run"; exit 1
  fi
  plan=$(git show "$commit:configs/experiments.json" 2>/dev/null | base64 | tr -d '\n') || plan=""
  plans+="$file ${plan:--}"$'\n'
done <<< "$runs"
printf '%s' "$plans" | STDIN=1 scripts/noderun.sh node scripts/check-predictions.mjs compare
