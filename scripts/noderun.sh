#!/usr/bin/env bash
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
IMAGE=${POLICYCI_NODE_IMAGE:-node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e}
NETFLAG=(--network none)
if [[ ${NET:-0} == 1 ]]; then NETFLAG=(); fi

# Testnet evidence must name the commit that already held its predictions, so
# only a clean runner/verify/configs tree gets one.
if [[ -z ${POLICYCI_PREDICTION_COMMIT:-} ]] && git -C "$ROOT" rev-parse HEAD >/dev/null 2>&1 \
  && [[ -z $(git -C "$ROOT" status --porcelain -- runner verify configs contracts) ]]; then
  POLICYCI_PREDICTION_COMMIT=$(git -C "$ROOT" rev-parse HEAD)
fi

exec docker run --rm ${STDIN:+-i} ${NETFLAG[@]+"${NETFLAG[@]}"} \
  --user "$(id -u):$(id -g)" \
  --cap-drop ALL --security-opt no-new-privileges \
  --tmpfs /tmp:rw,exec,size=256m \
  -e HOME=/tmp -e POLICYCI_PREDICTION_COMMIT="${POLICYCI_PREDICTION_COMMIT:-}" \
  -v "$ROOT:/work" -w /work \
  "$IMAGE" "$@"
