#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ -f .env ]]; then
  set -a
  # shellcheck source=/dev/null
  source .env
  set +a
fi

HOST_PORT="${ZM_RTMS_PORT:-8081}"

docker compose stop cloudflared captions-bridge >/dev/null 2>&1 || true
lsof -i ":${HOST_PORT}" -sTCP:LISTEN -t 2>/dev/null | xargs kill 2>/dev/null || true

echo "✅ v5 host stack stopped"
