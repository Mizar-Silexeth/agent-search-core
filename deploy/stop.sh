#!/bin/bash
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
LABEL="com.local.agent-search"

PORT="${PORT:-8787}" "$ROOT/deploy/cloudflared.sh" stop 2>/dev/null || true
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
PID_FILE="$HOME/Library/Logs/agent-search/server.pid"
if [[ -f "$PID_FILE" ]]; then
  pid="$(<"$PID_FILE")"
  if [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null; then
    kill "$pid" 2>/dev/null || true
  fi
  rm -f "$PID_FILE"
fi

echo "agent-search service stopped"
echo "plist retained at $HOME/Library/LaunchAgents/$LABEL.plist"
