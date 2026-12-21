#!/bin/sh
# Run a command inside the pinned tooling image. Only the repo is mounted; no network unless NET=1.
# Usage: scripts/dockerrun.sh <command...>
set -eu
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
IMAGE="${POLICYCI_IMAGE:-policyci-tools:s01}"
NETFLAG="--network none"
[ "${NET:-0}" = "1" ] && NETFLAG=""
# git inside the container must trust the bind-mounted repo (owner differs from container user)
exec docker run --rm $NETFLAG \
  --user "$(id -u):$(id -g)" \
  --cap-drop ALL --security-opt no-new-privileges \
  --tmpfs /tmp:rw,exec,size=256m \
  -e HOME=/tmp -e PYTHONPATH=/work/verify/lint \
  -e GIT_CONFIG_COUNT=1 -e GIT_CONFIG_KEY_0=safe.directory -e GIT_CONFIG_VALUE_0='*' \
  -v "$ROOT:/work" -w /work \
  "$IMAGE" "$@"
