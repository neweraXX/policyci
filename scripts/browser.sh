#!/usr/bin/env bash
# Runs report/browser against report/out in Chromium. No network unless LIVE=1.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
IMAGE=mcr.microsoft.com/playwright:v1.58.0-noble@sha256:35c7d48b4ccaf3aca5018f5f1bf7f50c7da7d61d176c530741f4f2e9ca336c34
NETFLAG=(--network none)
LOG=$(mktemp)
trap 'rm -f "$LOG"' EXIT
if [[ ${LIVE:-0} == 1 ]]; then NETFLAG=(); fi
docker run --rm ${NETFLAG[@]+"${NETFLAG[@]}"} --user "$(id -u):$(id -g)" --shm-size 512m \
  --cap-drop ALL --security-opt no-new-privileges --tmpfs /tmp:rw,exec,size=512m \
  -e HOME=/tmp -e LIVE="${LIVE:-0}" -v "$ROOT/report:/work/report:ro" -w /work \
  "$IMAGE" node --test --test-force-exit --test-timeout=120000 report/browser/web.test.mjs | tee "$LOG" || status=$?
# On GitHub, put the reason where it can be read without signing in.
if [[ ${status:-0} != 0 && -n ${GITHUB_ACTIONS:-} ]]; then
  grep -E "^ *(✖|not ok|\[?Error|AssertionError|Input|')|Chromium|still not true" "$LOG" | sort -u | head -12 | sed 's/^ */::error::/'
fi
exit "${status:-0}"
