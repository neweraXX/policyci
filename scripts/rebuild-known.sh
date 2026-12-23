#!/usr/bin/env bash
# Rebuilds the public builds in known-builds.txt from OpenZeppelin source and compares hashes.
# Needs Docker and network; several minutes on the first run.
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
LIST="$ROOT/scripts/known-builds.txt"
WORK="$ROOT/target/known"
IMAGE=policyci-known:1
mkdir -p "$WORK"
awk '!/^#/ && (NF != 6 || $6 !~ /^[0-9a-f]+$/ || length($6) != 64) { print "bad line " NR; bad = 1 } !/^#/ { n++ } END { exit bad || !n }' "$LIST"
docker build -q -t "$IMAGE" -f "$ROOT/docker/known.Dockerfile" "$ROOT/docker" >/dev/null

# The accounts built with Rust 1.91.1 were built on a Mac. On Linux the same source gives the same functions in another
# order, because the name of the build machine takes part in the order. So the compiler reports a Mac here.
cat > "$WORK/rustc-on-mac" <<'SH'
#!/bin/sh
rustc "$@" > /tmp/rustc.$$; code=$?
case "$*" in -vV) sed 's/^host: .*/host: aarch64-apple-darwin/' /tmp/rustc.$$;; *) cat /tmp/rustc.$$;; esac
rm -f /tmp/rustc.$$; exit $code
SH
chmod +x "$WORK/rustc-on-mac"

in_box() { # directory, stellar-cli version, rust version, command...
  local dir=$1 cli=$2 rust=$3; shift 3
  docker run --rm --user "$(id -u):$(id -g)" --cap-drop ALL --security-opt no-new-privileges \
    -e HOME=/tmp -e CARGO_HOME=/work/.cargo-home -e RUSTUP_TOOLCHAIN="$rust" -e RUSTC=/rustc-on-mac \
    -v "$WORK/rustc-on-mac:/rustc-on-mac:ro" -v "$dir:/work" "$IMAGE" sh -c 'PATH=/opt/stellar-$0:$PATH; exec "$@"' "$cli" "$@"
}

# Every build of one source revision with one pair of tools.
rebuild() { # revision, stellar-cli version, rust version
  local rev=$1 cli=$2 rust=$3 dir="$WORK/${1:0:7}-$2-$3" kind package expected file built status=0
  if [[ ! -d "$dir/.git" ]]; then
    git init -q "$dir"
    git -C "$dir" fetch -q --depth 1 https://github.com/OpenZeppelin/stellar-contracts "$rev"
    git -C "$dir" checkout -q FETCH_HEAD
  fi
  if [[ $(git -C "$dir" rev-parse HEAD) != "$rev" || -n $(git -C "$dir" status --porcelain --untracked-files=no) ]]; then
    echo "FAIL $dir is not a clean checkout of $rev; delete it and run again"; return 1
  fi
  while read -r kind package expected; do
    file="${package//-/_}.wasm"
    rm -f "$dir/out/$file"
    in_box "$dir" "$cli" "$rust" stellar contract build --locked --optimize=true --package "$package" --out-dir /work/out \
      </dev/null > "$dir/$package.log" 2>&1 || true
    built=$(in_box "$dir" "$cli" "$rust" sha256sum "/work/out/$file" </dev/null 2>/dev/null | cut -d' ' -f1 || true)
    if [[ "$built" == "$expected" ]]; then echo "ok   ${expected:0:8} $kind"; else
      echo "FAIL ${expected:0:8} $kind: built ${built:-nothing}, see $dir/$package.log"; status=1; fi
  done < <(awk -v r="$rev" -v c="$cli" -v t="$rust" '$2 == r && $3 == c && $4 == t { print $1, $5, $6 }' "$LIST")
  return "$status"
}

pids=()
while read -r rev cli rust; do rebuild "$rev" "$cli" "$rust" & pids+=($!); done \
  < <(grep -v '^#' "$LIST" | awk '{ print $2, $3, $4 }' | sort -u)
status=0
for pid in "${pids[@]}"; do wait "$pid" || status=1; done
exit "$status"
