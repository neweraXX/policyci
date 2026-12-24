#!/usr/bin/env bash
# The GitHub Action: checks ACCOUNT, or previews the transaction in the file TRANSACTION of the caller's repository, for one KEY.
set -euo pipefail
WORKSPACE=$(realpath "${GITHUB_WORKSPACE:-$PWD}")
cd "$(dirname "$0")/.."

finish() { # result, exit code, message
  if [[ -n ${GITHUB_OUTPUT:-} ]]; then echo "result=$1" >> "$GITHUB_OUTPUT"; fi
  if [[ $2 != 0 ]]; then echo "::error::policyci: $3"; fi
  exit "$2"
}

if [[ -z ${KEY:-} ]]; then finish incomplete 2 "give the bot's key; without it, a key with full control would not be reported"; fi
if [[ -n ${ACCOUNT:-} && -n ${TRANSACTION:-} || -z ${ACCOUNT:-}${TRANSACTION:-} ]]; then finish incomplete 2 "give either account or transaction"; fi

if [[ -n ${ACCOUNT:-} ]]; then question=(check "$ACCOUNT"); else
  file=$(realpath "$WORKSPACE/$TRANSACTION" 2>/dev/null || true)
  if [[ ! -f $file || $file != "$WORKSPACE"/* ]]; then finish incomplete 2 "transaction must be a file inside the repository; is there an actions/checkout step before this one?"; fi
  text=$(tr -d '[:space:]' < "$file")
  if [[ ! $text =~ ^[A-Za-z0-9+/]+=*$ ]]; then finish incomplete 2 "the transaction file is not base64"; fi
  question=(preview "$text")
fi

[[ -d node_modules ]] || NET=1 scripts/noderun.sh npm ci --ignore-scripts --no-audit --no-fund --silent
status=0
answer=$(NET=1 scripts/noderun.sh node live/cli.mjs "${question[@]}" --key "$KEY" 2>&1) || status=$?

# Permission names are written by strangers. While commands are stopped, GitHub reads nothing in them as an instruction.
token="policyci-$(od -An -N16 -tx1 /dev/urandom | tr -d ' \n')"
printf '::stop-commands::%s\n%s\n::%s::\n' "$token" "$answer" "$token"
if [[ -n ${GITHUB_STEP_SUMMARY:-} ]]; then { echo '### policyci'; echo; sed 's/^/    /' <<< "$answer"; echo; } >> "$GITHUB_STEP_SUMMARY"; fi

case $status in
  0) finish clean 0 ;;
  1) finish problem 1 "this key can do too much. The log says which permission." ;;
  2) finish incomplete 2 "not everything could be judged, or the input could not be read. The log says why." ;;
  *) finish network "$status" "testnet could not be read" ;;
esac
