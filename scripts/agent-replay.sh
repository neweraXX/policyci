#!/usr/bin/env bash
# Runs the 24 agent runs against a local model. Ollama runs in its own container, reachable from this machine only.
set -euo pipefail
cd "$(dirname "$0")/.."

MODEL=${AGENT_REPLAY_MODEL:-qwen2.5:3b}
NAME=policyci-ollama
CPUS=${AGENT_REPLAY_CPUS:-3}

if ! docker ps --format '{{.Names}}' | grep -qx "$NAME"; then
  echo "Starting Ollama with $CPUS CPUs..."
  docker run -d --name "$NAME" --cpus="$CPUS" -p 127.0.0.1:11434:11434 --security-opt no-new-privileges ollama/ollama:latest >/dev/null
  echo "Waiting for Ollama..."
  for _ in $(seq 1 30); do
    if curl -sf http://localhost:11434/ >/dev/null 2>&1; then break; fi
    sleep 1
  done
fi

if ! docker exec "$NAME" ollama list 2>/dev/null | grep -q "$MODEL"; then
  echo "Downloading $MODEL, once..."
  docker exec "$NAME" ollama pull "$MODEL"
fi

# Prints the load every 20 s. Ctrl-C is safe: every finished run is already saved.
(
  while docker ps --format '{{.Names}}' | grep -qx "$NAME"; do
    docker stats --no-stream --format '  [load] {{.Name}}: CPU {{.CPUPerc}}  RAM {{.MemUsage}}' "$NAME" 2>/dev/null || true
    sleep 20
  done
) &
WATCHER=$!
trap 'kill "$WATCHER" 2>/dev/null || true' EXIT

echo "Starting 24 runs, with a 3 s pause between them..."
AGENT_REPLAY_MODEL="$MODEL" NET=1 scripts/noderun.sh node scripts/agent-replay.mjs

echo
echo "Done. Ollama ($NAME) is still running. To stop and remove it:"
echo "  docker rm -f $NAME && docker rmi ollama/ollama:latest"
