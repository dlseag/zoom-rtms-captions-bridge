#!/usr/bin/env bash
# OAuth + RTMS trigger in one shot (same as v4 trigger.sh).
# If ZOOM_TEST_TOKEN is already set in .env, skips OAuth and goes straight to trigger.
# After OAuth, auto-saves the token back to .env so you don't have to copy-paste.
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

MEETING="${1:-${ZOOM_MEETING_NUMBER:-}}"
if [[ -z "$MEETING" ]]; then
  echo "Usage: $0 [meeting_number] [access_token]" >&2
  echo "  Or set ZOOM_MEETING_NUMBER in .env" >&2
  exit 1
fi

TOKEN="${2:-${ZOOM_TEST_TOKEN:-}}"

if [[ -z "$TOKEN" ]]; then
  echo "▶ No ZOOM_TEST_TOKEN — starting OAuth (browser will open)..."
  echo "   After authorizing, token is saved to .env automatically."

  # -T = no pseudo-TTY (needed for pipe); output still shown via tee /dev/tty
  TOKEN=$(
    docker compose exec -T captions-bridge npm run -s get-token 2>&1 \
      | tee /dev/tty \
      | grep -E "^eyJ" \
      | tail -1 \
    || true
  )

  if [[ -z "$TOKEN" ]]; then
    echo "❌ Could not capture token from OAuth flow." >&2
    echo "   Try: ./scripts/get-token.sh, then set ZOOM_TEST_TOKEN=eyJ... in .env" >&2
    exit 1
  fi

  # Save token back to .env so subsequent runs skip OAuth
  if grep -q "^ZOOM_TEST_TOKEN=" .env; then
    # macOS sed requires '' after -i
    sed -i '' "s|^ZOOM_TEST_TOKEN=.*|ZOOM_TEST_TOKEN=${TOKEN}|" .env
  else
    echo "ZOOM_TEST_TOKEN=${TOKEN}" >> .env
  fi
  echo "✅ Token saved to .env"
fi

echo "Token: ${TOKEN:0:20}..."

LOG="${RTMS_LOG:-/tmp/obs-asr-v5/rtms.log}"
mkdir -p "$(dirname "$LOG")"

do_trigger() {
  local tok="$1"
  docker compose exec -T captions-bridge node src/start-rtms.js "${MEETING}" "${tok}" 2>&1 | tee -a "$LOG"
  return "${PIPESTATUS[0]}"
}

set +e
do_trigger "${TOKEN}"
EXIT_CODE=$?
set -e

if [[ $EXIT_CODE -eq 2 ]]; then
  echo
  echo "🔄 Token 已过期，清空缓存并重新 OAuth..."
  sed -i '' "s|^ZOOM_TEST_TOKEN=.*|ZOOM_TEST_TOKEN=|" .env
  TOKEN=$(
    docker compose exec -T captions-bridge npm run -s get-token 2>&1 \
      | tee /dev/tty \
      | grep -E "^eyJ" \
      | tail -1 \
    || true
  )
  if [[ -z "$TOKEN" ]]; then
    echo "❌ OAuth 重试失败，请手动运行 ./scripts/get-token.sh" >&2
    exit 1
  fi
  sed -i '' "s|^ZOOM_TEST_TOKEN=.*|ZOOM_TEST_TOKEN=${TOKEN}|" .env
  echo "✅ Token 已更新，重新触发 RTMS..."
  set +e
  do_trigger "${TOKEN}"
  EXIT_CODE=$?
  set -e
fi

if [[ $EXIT_CODE -ne 0 ]]; then
  echo "❌ RTMS 触发失败（exit $EXIT_CODE）。请检查 Token 和 App 权限。" >&2
  exit "$EXIT_CODE"
fi

echo
echo "✅ RTMS start request sent. Bridge log (last 20 lines):"
docker logs --tail 20 rtms-captions-bridge-v5 2>&1 | sed 's/^/  /'
echo
echo "📊 Follow live: docker logs -f rtms-captions-bridge-v5"
