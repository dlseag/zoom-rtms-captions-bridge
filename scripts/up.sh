#!/usr/bin/env bash
# Start v5 stack (captions-bridge + cloudflared). Same spirit as v4 ./scripts/up.sh.
set -euo pipefail
cd "$(dirname "$0")/.."

if [[ ! -f .env ]]; then
  echo "❌ Missing .env — copy .env.example to .env and set ZM_RTMS_CLIENT, ZM_RTMS_SECRET, CAPTIONS_WS" >&2
  exit 1
fi

set -a
# shellcheck source=/dev/null
source .env
set +a

LOG="${LOG:-/tmp/obs-asr-v5}"
mkdir -p "$LOG"

HOST_PORT="${ZM_RTMS_PORT:-8081}"
OAUTH_PORT="${ZOOM_OAUTH_PORT:-3000}"

# v4 host rtms-server also uses 8081 — warn if non-docker listener
if command -v lsof >/dev/null 2>&1; then
  if lsof -i ":${HOST_PORT}" -sTCP:LISTEN 2>/dev/null | grep -v -E 'com\.docker|Docker' >/dev/null 2>&1; then
    echo "⚠️  Port ${HOST_PORT} is in use by a non-Docker process (v4 rtms-server?). Stop it or set ZM_RTMS_PORT in .env." >&2
  fi
fi

echo "▶ docker compose up (captions-bridge + cloudflared) ..."
docker compose up -d --build

echo "▶ waiting for webhook port ${HOST_PORT} ..."
for _i in $(seq 1 40); do
  if nc -z 127.0.0.1 "${HOST_PORT}" 2>/dev/null; then
    echo "   listening on ${HOST_PORT}"
    break
  fi
  sleep 0.5
done
if ! nc -z 127.0.0.1 "${HOST_PORT}" 2>/dev/null; then
  echo "   ⚠️  port ${HOST_PORT} not reachable — see docker logs rtms-captions-bridge-v5" >&2
fi

echo "▶ waiting for cloudflared tunnel ..."
for _i in $(seq 1 30); do
  if docker logs --tail 60 rtms-cloudflared-v5 2>&1 \
      | grep -Eq 'Registered tunnel connection|Connection .* registered|INF Registered tunnel connection'; then
    echo "   tunnel registered ✅"
    break
  fi
  sleep 1
done

# ── Health check ────────────────────────────────────────────────────────────
_check() {
  local name=$1 cmd=$2
  if eval "$cmd" >/dev/null 2>&1; then
    echo "  ✅ $name"
  else
    echo "  ❌ $name"
  fi
}

echo
echo "Health (v5 RTMS captions bridge):"
_check "docker (rtms-captions-bridge-v5)" "docker ps --filter name=^rtms-captions-bridge-v5\$ --filter status=running -q | grep -q ."
_check "webhook host :${HOST_PORT}" "nc -z 127.0.0.1 ${HOST_PORT}"
_check "OAuth helper host :${OAUTH_PORT}" "nc -z 127.0.0.1 ${OAUTH_PORT}"
_check "cloudflared tunnel" "docker logs --tail 60 rtms-cloudflared-v5 2>&1 | grep -Eq 'Registered tunnel connection|Connection .* registered|INF Registered tunnel connection'"

echo
if docker ps --format '{{.Names}}' | grep -q '^rtms-captions-bridge-v5$'; then
  echo "Last bridge log lines:"
  docker logs --tail 10 rtms-captions-bridge-v5 2>&1 | sed 's/^/  /'
fi

echo
echo "👉 Next:"
echo "   1) 开 Zoom 会议（会议号 ${ZOOM_MEETING_NUMBER:-未设置}）"
echo "   2) ./scripts/trigger.sh     # OAuth（首次/过期）+ PATCH 触发 RTMS"
echo
echo "📊 Logs:"
echo "   docker logs -f rtms-captions-bridge-v5   # webhook + 字幕"
echo "   docker logs -f rtms-cloudflared-v5        # 隧道状态"
