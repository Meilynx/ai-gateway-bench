#!/usr/bin/env bash
# Starts the upstream stub on :8080 (200 ms simulated upstream) in the background.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p results/local
if curl -fsS localhost:8080/healthz >/dev/null 2>&1; then echo "stub already up"; exit 0; fi
PORT=8080 DELAY_MS=${DELAY_MS:-200} nohup node stub/server.mjs > results/local/stub.log 2>&1 &
echo $! > results/local/stub.pid
for i in $(seq 1 20); do curl -fsS localhost:8080/healthz >/dev/null 2>&1 && { echo "stub up (pid $(cat results/local/stub.pid))"; exit 0; }; sleep 0.25; done
echo "stub failed to start; see results/local/stub.log" >&2; exit 1
