#!/usr/bin/env bash
# Usage: scripts/contract.sh test|build   (needs Docker; downloads crates on the first run)
# Crates are fetched with network access; tests and builds then run without it.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
IMAGE=policyci-contract:2
CACHE="$ROOT/.cargo-home"
mkdir -p "$CACHE" "$ROOT/target"

docker build -q -t "$IMAGE" -f "$ROOT/docker/contract.Dockerfile" "$ROOT/docker" >/dev/null

run() {
  local network=$1 offline=false; shift
  [[ $network == none ]] && offline=true
  docker run --rm --network "$network" --user "$(id -u):$(id -g)" \
    --cap-drop ALL --security-opt no-new-privileges \
    -e HOME=/tmp -e CARGO_HOME=/work/.cargo-home -e CARGO_TARGET_DIR=/work/target -e CARGO_NET_OFFLINE="$offline" \
    -v "$ROOT:/work" -w /work/contracts/call_guard "$IMAGE" "$@"
}

manifest() { # value of one call_guard field in MANIFEST.json
  sed -n '/"call_guard"/,/}/s/.*"'"$1"'": "\([0-9a-f]*\)".*/\1/p' "$ROOT/contracts/prebuilt/MANIFEST.json"
}

compare() { # name, actual, field
  local expected; expected=$(manifest "$3")
  if [[ "$2" != "$expected" ]]; then echo "FAIL $1: built $2, MANIFEST.json has $expected"; return 1; fi
  echo "ok   $1 $2"
}

run bridge cargo fetch --locked --quiet
case "${1:-}" in
  test)
    run none cargo fmt --check
    run none cargo clippy --locked --offline --all-targets -- -D warnings
    run none cargo test --locked --offline
    ;;
  build)
    run none stellar contract build --locked --out-dir /work/target/contract
    wasm=$(run none sha256sum /work/target/contract/call_guard.wasm)
    published=$(run none sha256sum out/call_guard.wasm)
    source=$(run none sh /work/scripts/contract-source-hash.sh)
    compare "source" "$source" source_sha256
    compare "published wasm" "${published%% *}" sha256
    compare "rebuilt wasm" "${wasm%% *}" sha256
    ;;
  *) echo "usage: scripts/contract.sh test|build"; exit 2 ;;
esac
