#!/usr/bin/env bash
# OAuth + RTMS trigger for host-mode captions-bridge.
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
LOG="${RTMS_LOG:-/tmp/obs-asr-v5/rtms.log}"
mkdir -p "$(dirname "$LOG")"

run_node() {
  (
    cd captions-bridge
    if [[ -s "$HOME/.nvm/nvm.sh" ]]; then
      # shellcheck source=/dev/null
      source "$HOME/.nvm/nvm.sh"
      nvm use "${NODE_VERSION:-22}" >/dev/null
    fi
    "$@"
  )
}

get_token() {
  run_node npm run -s get-token 2>&1 \
    | tee /dev/tty \
    | grep -E "^eyJ" \
    | tail -1 \
    || true
}

if [[ -z "$TOKEN" ]]; then
  echo "▶ No ZOOM_TEST_TOKEN — starting OAuth (browser will open)..."
  TOKEN="$(get_token)"
  if [[ -z "$TOKEN" ]]; then
    echo "❌ Could not capture token from OAuth flow." >&2
    exit 1
  fi
  if grep -q "^ZOOM_TEST_TOKEN=" .env; then
    sed -i '' "s|^ZOOM_TEST_TOKEN=.*|ZOOM_TEST_TOKEN=${TOKEN}|" .env
  else
    echo "ZOOM_TEST_TOKEN=${TOKEN}" >> .env
  fi
  echo "✅ Token saved to .env"
fi

echo "Token: ${TOKEN:0:20}..."

do_trigger() {
  local tok="$1"
  run_node node src/start-rtms.js "${MEETING}" "${tok}" 2>&1 | tee -a "$LOG"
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
  TOKEN="$(get_token)"
  if [[ -z "$TOKEN" ]]; then
    echo "❌ OAuth 重试失败" >&2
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
echo "✅ RTMS start request sent. Host bridge log (last 25 lines):"
tail -25 /tmp/obs-asr-v5/rtms-host.log 2>/dev/null | sed 's/^/  /' || true
echo
echo "📊 Follow live: tail -f /tmp/obs-asr-v5/rtms-host.log"
