#!/usr/bin/env bash
# Re-reads every published transaction from Horizon and Soroban RPC, after checking the prediction commits.
set -euo pipefail
cd "$(dirname "$0")/.."

scripts/check-predictions.sh
history=no
if [[ $(git rev-parse --is-shallow-repository 2>/dev/null) == false ]]; then history=yes; fi
runs=$(scripts/noderun.sh node scripts/check-predictions.mjs runs)
status=0
while read -r file commit _; do
  echo "== $file"
  time=""
  if [[ $history == yes ]]; then time=$(git show -s --format=%cI "$commit"); else echo "note: no git history, so the prediction date is not checked"; fi
  NET=1 scripts/noderun.sh node verify/cli.mjs verify-online --input "$file" ${time:+--commit-time "$time"} </dev/null || status=$?
done <<< "$runs"
echo "== the two walkthroughs shown on the website"
NET=1 scripts/noderun.sh node scripts/walkthrough.mjs verify </dev/null || status=$?
exit "$status"
