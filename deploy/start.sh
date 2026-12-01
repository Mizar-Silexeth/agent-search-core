#!/bin/bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LABEL="com.local.agent-search"
PORT="${PORT:-8787}"
HOST="${HOST:-127.0.0.1}"
NODE_BIN="${NODE_BIN:-$(command -v node || true)}"
LOG_DIR="${LOG_DIR:-$HOME/Library/Logs/agent-search}"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
TOKEN="${AGENT_SEARCH_API_TOKEN:-}"
TOKEN_FILE="${AGENT_SEARCH_TOKEN_FILE:-${XDG_CONFIG_HOME:-$HOME/.config}/agent-search/api-token}"

if [[ -z "$TOKEN" ]]; then
  TOKEN="$(security find-generic-password -s agent-search-core-api-token -w 2>/dev/null || true)"
fi
if [[ -z "$TOKEN" && -f "$TOKEN_FILE" ]]; then
  TOKEN="$(<"$TOKEN_FILE")"
fi
if [[ -z "$TOKEN" ]]; then
  echo "AGENT_SEARCH_API_TOKEN is required (or set AGENT_SEARCH_TOKEN_FILE to a token file)." >&2
  exit 1
fi
if [[ -z "$NODE_BIN" ]]; then
  echo "node was not found; set NODE_BIN to the Node executable." >&2
  exit 1
fi
if [[ ! -f "$ROOT/dist/src/cli.js" ]]; then
  echo "dist/src/cli.js is missing; run npm run build first." >&2
  exit 1
fi

mkdir -p "$HOME/Library/LaunchAgents" "$LOG_DIR"
python3 - "$ROOT/deploy/launchd/com.local.agent-search.plist.template" "$PLIST" "$NODE_BIN" "$ROOT" "$HOST" "$PORT" "$TOKEN" "$LOG_DIR" <<'PY'
import sys
from xml.sax.saxutils import escape

template_path, output_path, node_bin, project_root, host, port, token, log_dir = sys.argv[1:]
with open(template_path, 'r', encoding='utf-8') as handle:
    text = handle.read()
values = {
    '{{NODE_BIN}}': node_bin,
    '{{PROJECT_ROOT}}': project_root,
    '{{HOST}}': host,
    '{{PORT}}': port,
    '{{API_TOKEN}}': token,
    '{{LOG_DIR}}': log_dir,
}
for key, value in values.items():
    text = text.replace(key, escape(value))
with open(output_path, 'w', encoding='utf-8') as handle:
    handle.write(text)
PY
chmod 600 "$PLIST"

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
if launchctl bootstrap "gui/$(id -u)" "$PLIST" 2>/dev/null; then
  launchctl kickstart -k "gui/$(id -u)/$LABEL"
  echo "agent-search launchd service started on http://$HOST:$PORT"
else
  nohup env AGENT_SEARCH_API_TOKEN="$TOKEN" "$NODE_BIN" "$ROOT/dist/src/cli.js" serve --host "$HOST" --port "$PORT" >"$LOG_DIR/server.out" 2>&1 &
  echo "$!" >"$LOG_DIR/server.pid"
  echo "agent-search fallback service started on http://$HOST:$PORT (pid $(<"$LOG_DIR/server.pid"))"
fi
echo "plist: $PLIST"
echo "logs: $LOG_DIR"
if [[ "${1:-}" == "--tunnel" ]]; then
  PORT="$PORT" "$ROOT/deploy/cloudflared.sh" start
fi
