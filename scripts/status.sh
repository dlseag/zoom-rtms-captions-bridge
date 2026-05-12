#!/usr/bin/env bash
cd "$(dirname "$0")/.."
if [[ -f .env ]]; then
  set -a
  # shellcheck source=/dev/null
  source .env
  set +a
fi

HOST_PORT="${ZM_RTMS_PORT:-8081}"
OAUTH_PORT="${ZOOM_OAUTH_PORT:-3000}"

check() {
  local name=$1 cmd=$2
  if eval "$cmd" >/dev/null 2>&1; then
    echo "  ✅ $name"
  else
    echo "  ❌ $name"
  fi
}

echo "Health (v5 RTMS captions bridge):"
check "docker (rtms-captions-bridge-v5)" "docker ps --filter name=^rtms-captions-bridge-v5\$ --filter status=running -q | grep -q ."
check "webhook host :${HOST_PORT}" "nc -z 127.0.0.1 ${HOST_PORT}"
check "OAuth helper host :${OAUTH_PORT} (get-token)" "nc -z 127.0.0.1 ${OAUTH_PORT}"
check "cloudflared tunnel" "docker logs --tail 60 rtms-cloudflared-v5 2>&1 | grep -Eq 'Registered tunnel connection|Connection .* registered|INF Registered tunnel connection'"

echo
if docker ps --format '{{.Names}}' | grep -q '^rtms-captions-bridge-v5$'; then
  echo "Last log lines:"
  docker logs --tail 15 rtms-captions-bridge-v5 2>&1 | sed 's/^/  /'
else
  echo "  (container not running)"
fi
