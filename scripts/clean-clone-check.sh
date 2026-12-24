#!/bin/sh
# Clone the committed HEAD into a temp dir, run `make build test lint verify demo test-browser` there (Docker), log one line to docs/DAILY-VERIFY.md.
# Uses committed state only: uncommitted changes are NOT tested (by design).
set -u
SRC="$(cd "$(dirname "$0")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
git clone -q --no-local "$SRC" "$TMP/policyci" || { echo "clone failed"; exit 1; }
HASH="$(git -C "$TMP/policyci" rev-parse --short=12 HEAD)"
WHEN="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
if (cd "$TMP/policyci" && make build test lint verify demo test-browser) >"$TMP/log" 2>&1; then
  RESULT=PASS; CODE=0
else
  RESULT=FAIL; CODE=1
fi
tail -n 25 "$TMP/log"
LOG="$SRC/docs/DAILY-VERIFY.md"
[ -f "$LOG" ] || printf '# Daily clean-clone verify\n\nOne line per run of `make clean-clone-check` (clone of committed HEAD, then `make build test lint verify demo` in Docker).\n\n' > "$LOG"
echo "- $WHEN | commit $HASH | $RESULT | make build test lint verify demo test-browser" >> "$LOG"
echo "clean-clone-check: $RESULT (commit $HASH)"
exit $CODE
