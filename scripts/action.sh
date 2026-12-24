#!/usr/bin/env bash
# The GitHub Action: checks ACCOUNT, or previews TRANSACTION (a file in the caller's repository, or the text itself).
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ -n ${ACCOUNT:-} && -n ${TRANSACTION:-} || -z ${ACCOUNT:-}${TRANSACTION:-} ]]; then echo "::error::give either account or transaction"; exit 2; fi
[[ -d node_modules ]] || NET=1 scripts/noderun.sh npm ci --ignore-scripts --no-audit --no-fund --silent

if [[ -n ${ACCOUNT:-} ]]; then question=(check "$ACCOUNT"); else
  file="${GITHUB_WORKSPACE:-$PWD}/$TRANSACTION"
  if [[ -f $file ]]; then TRANSACTION=$(<"$file"); fi
  question=(preview "$TRANSACTION")
fi
if [[ -n ${KEY:-} ]]; then question+=(--key "$KEY"); fi
status=0
answer=$(NET=1 scripts/noderun.sh node live/cli.mjs "${question[@]}" 2>&1) || status=$?
echo "$answer"
if [[ -n ${GITHUB_STEP_SUMMARY:-} ]]; then printf '### policyci\n\n```text\n%s\n```\n' "$answer" >> "$GITHUB_STEP_SUMMARY"; fi
case $status in
  0) ;;
  1) echo "::error::policyci: a key can do too much. The log says which permission." ;;
  2) echo "::error::policyci: not everything could be judged, or the input could not be read. The log says why." ;;
  *) echo "::error::policyci: testnet could not be read" ;;
esac
exit "$status"
