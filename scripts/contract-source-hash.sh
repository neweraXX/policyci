#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$ROOT/contracts/call_guard"

printf '%s\n' Cargo.lock Cargo.toml src/*.rs \
  | LC_ALL=C sort \
  | xargs cat \
  | sha256sum \
  | cut -d ' ' -f 1
