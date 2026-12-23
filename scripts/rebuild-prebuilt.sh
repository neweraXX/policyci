#!/usr/bin/env bash
# Rebuilds every file in contracts/prebuilt from source and compares hashes with MANIFEST.json.
# Sources: OpenZeppelin/stellar-contracts at the two pinned revisions, plus contracts/fixtures.
# Needs Docker and network; several minutes on the first run.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
IMAGE=policyci-contract:2
WORK="$ROOT/target/prebuilt"
EXAMPLES=examples/multisig-smart-account
mkdir -p "$WORK" "$ROOT/.cargo-home"
docker build -q -t "$IMAGE" -f "$ROOT/docker/contract.Dockerfile" "$ROOT/docker" >/dev/null

status=0
rebuild() { # set name, OpenZeppelin revision, packages...
  local name=$1 rev=$2 dir="$WORK/$1"; shift 2
  if [[ ! -d "$dir/.git" ]]; then
    git init -q "$dir"
    git -C "$dir" fetch -q --depth 1 https://github.com/OpenZeppelin/stellar-contracts "$rev"
    git -C "$dir" checkout -q FETCH_HEAD
  fi
  local package
  for package in "$@"; do
    [[ -d "$ROOT/contracts/fixtures/$package" ]] && cp -R "$ROOT/contracts/fixtures/$package" "$dir/$EXAMPLES/"
  done
  for package in "$@"; do
    docker run --rm --user "$(id -u):$(id -g)" --cap-drop ALL --security-opt no-new-privileges \
      -e HOME=/tmp -e CARGO_HOME=/cargo -e CARGO_TARGET_DIR=/work/target \
      -v "$ROOT/.cargo-home:/cargo" -v "$dir:/work" -w /work \
      "$IMAGE" stellar contract build --package "$package" --out-dir /work/out > "$dir/$package.log" 2>&1 \
      || { echo "FAIL $name/$package: build failed, see $dir/$package.log"; status=1; continue; }
  done
  local file built expected
  for file in "$ROOT/contracts/prebuilt/$name"/*.wasm; do
    file=$(basename "$file")
    expected=$(sed -n 's#.*"'"$name/$file"'": "\([0-9a-f]*\)".*#\1#p' "$ROOT/contracts/prebuilt/MANIFEST.json")
    built=$(docker run --rm --network none -v "$dir/out:/o:ro" "$IMAGE" sha256sum "/o/$file" 2>/dev/null | cut -d' ' -f1 || true)
    if [[ -n "$built" && "$built" == "$expected" ]]; then echo "ok   $name/$file"; else echo "FAIL $name/$file: built ${built:-nothing}, MANIFEST.json has $expected"; status=1; fi
  done
}

MAIN=c7e9cc845ccffc21a4caf24fca02eb84727db66f
V080=ddc327eb92d63709436da3a8455f641c2d5476c5
OZ_COMMON=(multisig-ed25519-verifier-example multisig-spending-limit-policy-example)
rebuild v080 "$V080" "${OZ_COMMON[@]}" spike-account spike-noop
rebuild main "$MAIN" "${OZ_COMMON[@]}" multisig-recipient-guard-policy-example matrix-account spike-noop
rebuild blend "$MAIN" multisig-ed25519-verifier-example frequency-limit-policy callguard-account
exit $status
