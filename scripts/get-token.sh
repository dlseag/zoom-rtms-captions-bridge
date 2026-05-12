#!/usr/bin/env bash
# OAuth access token for RTMS PATCH API. Requires ./scripts/up.sh first (running container).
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

OAUTH_PORT="${ZOOM_OAUTH_PORT:-3000}"

echo "▶ OAuth helper on http://localhost:${OAUTH_PORT}/callback"
echo "   Ensure this URL is in your Zoom App OAuth allow list."
docker compose exec -it captions-bridge npm run get-token
