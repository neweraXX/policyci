#!/usr/bin/env bash
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
IMAGE=${POLICYCI_NODE_IMAGE:-node:22-bookworm-slim}
NETFLAG=(--network none)
if [[ ${NET:-0} == 1 ]]; then NETFLAG=(); fi

exec docker run --rm ${NETFLAG[@]+"${NETFLAG[@]}"} \
  --user "$(id -u):$(id -g)" \
  --cap-drop ALL --security-opt no-new-privileges \
  --tmpfs /tmp:rw,exec,size=256m \
  -e HOME=/tmp \
  -v "$ROOT:/work" -w /work \
  "$IMAGE" "$@"
