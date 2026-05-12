#!/usr/bin/env bash
# Start v5 in the same RTMS shape as v4: captions-bridge on the macOS host,
# cloudflared in Docker.
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ ! -f .env ]]; then
  echo "❌ Missing .env" >&2
  exit 1
fi

set -a
# shellcheck source=/dev/null
source .env
set +a

LOG="${LOG:-/tmp/obs-asr-v5}"
mkdir -p "$LOG"

HOST_PORT="${ZM_RTMS_PORT:-8081}"
NODE_VERSION="${NODE_VERSION:-22}"
HOST_CAPTIONS_WS="${CAPTIONS_WS:-${CAPTIONS_WS_URL:-}}"
if [[ "$HOST_CAPTIONS_WS" == *"host.docker.internal"* ]]; then
  HOST_CAPTIONS_WS="${HOST_CAPTIONS_WS//host.docker.internal/127.0.0.1}"
fi

echo "▶ stopping Docker captions-bridge if running ..."
docker compose stop captions-bridge >/dev/null 2>&1 || true

if command -v lsof >/dev/null 2>&1 && lsof -i ":${HOST_PORT}" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "⚠️  Port ${HOST_PORT} is already in use. Stop the old RTMS server first:" >&2
  lsof -i ":${HOST_PORT}" -sTCP:LISTEN >&2 || true
  exit 1
fi

echo "▶ starting host captions-bridge ..."
(
  cd captions-bridge
  if [[ -s "$HOME/.nvm/nvm.sh" ]]; then
    # shellcheck source=/dev/null
    source "$HOME/.nvm/nvm.sh"
    nvm use "$NODE_VERSION" >/dev/null
  fi
  if [[ ! -d node_modules ]]; then
    npm ci
  fi
  CAPTIONS_WS="$HOST_CAPTIONS_WS" nohup node src/server.js >"$LOG/rtms-host.log" 2>&1 &
)

for _i in $(seq 1 40); do
  if nc -z 127.0.0.1 "${HOST_PORT}" 2>/dev/null; then
    echo "   host captions-bridge listening on ${HOST_PORT}"
    break
  fi
  sleep 0.5
done

if ! nc -z 127.0.0.1 "${HOST_PORT}" 2>/dev/null; then
  echo "❌ host captions-bridge did not start. See $LOG/rtms-host.log" >&2
  exit 1
fi

echo "▶ starting cloudflared ..."
docker compose up -d --no-deps cloudflared

echo "▶ waiting for cloudflared tunnel ..."
for _i in $(seq 1 30); do
  if docker logs --tail 80 rtms-cloudflared-v5 2>&1 \
      | grep -Eq 'Registered tunnel connection|Connection .* registered|INF Registered tunnel connection'; then
    echo "   tunnel registered ✅"
    break
  fi
  sleep 1
done

echo
echo "Health (v5 host RTMS captions bridge):"
echo "  ✅ host captions-bridge :${HOST_PORT}"
echo "  ✅ downstream WS ${HOST_CAPTIONS_WS}"
docker ps --filter name=^rtms-cloudflared-v5$ --filter status=running -q | grep -q . \
  && echo "  ✅ cloudflared" || echo "  ❌ cloudflared"

echo
echo "👉 Next:"
echo "   1) 开 Zoom 会议（会议号 ${ZOOM_MEETING_NUMBER:-未设置}）"
echo "   2) ./scripts/trigger-host.sh"
echo
echo "📊 Logs:"
echo "   tail -f $LOG/rtms-host.log"
echo "   docker logs -f rtms-cloudflared-v5"
