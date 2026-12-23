#!/usr/bin/env bash
# Re-reads every published transaction from Horizon and Soroban RPC. Usage: verify-online.sh <results.json>...
set -euo pipefail
cd "$(dirname "$0")/.."
status=0
for file in "$@"; do
  echo "== $file"
  commit=$(sed -n 's/.*"commit": "\([0-9a-f]*\)".*/\1/p' "$file" | head -1)
  time=$(git show -s --format=%cI "$commit" 2>/dev/null || true)   # empty without git history: the date check is skipped
  NET=1 scripts/noderun.sh node verify/cli.mjs verify-online --input "$file" ${time:+--commit-time "$time"} || status=$?
done
exit "$status"
