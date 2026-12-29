#!/bin/zsh
set -eu
cd "${0:A:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if curl -fsS --max-time 2 http://127.0.0.1:4317/api/status | grep -q '"taxonomy"'; then
  open http://127.0.0.1:4317/
  exit 0
fi
if [[ ! -d node_modules/csv-parse || ! -d node_modules/csv-stringify ]]; then
  npm ci --ignore-scripts --no-fund --no-audit
fi
node server.js &
server_pid=$!
trap 'kill "$server_pid" 2>/dev/null || true' EXIT
for attempt in {1..50}; do
  if curl -fs --max-time 1 http://127.0.0.1:4317/api/status >/dev/null; then
    open http://127.0.0.1:4317/
    break
  fi
  sleep 0.2
done
wait "$server_pid"
