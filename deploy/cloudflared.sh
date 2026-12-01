#!/bin/bash
set -euo pipefail

PORT="${PORT:-8787}"
CLOUDFLARED_BIN="${CLOUDFLARED_BIN:-$HOME/.local/bin/cloudflared}"
LOG_DIR="${LOG_DIR:-$HOME/Library/Logs/agent-search}"
PID_FILE="$LOG_DIR/cloudflared.pid"
LOG_FILE="$LOG_DIR/cloudflared.log"

if [[ ! -x "$CLOUDFLARED_BIN" ]]; then
  if command -v cloudflared >/dev/null 2>&1; then
    CLOUDFLARED_BIN="$(command -v cloudflared)"
  else
    echo "cloudflared binary not found; set CLOUDFLARED_BIN." >&2
    exit 1
  fi
fi

running() {
  [[ -f "$PID_FILE" ]] || return 1
  local pid
  pid="$(<"$PID_FILE")"
  [[ "$pid" =~ ^[0-9]+$ ]] && kill -0 "$pid" 2>/dev/null
}

case "${1:-status}" in
  start)
    mkdir -p "$LOG_DIR"
    if running; then
      echo "cloudflared quick tunnel already running (pid $(<"$PID_FILE"))"
      exit 0
    fi
    nohup "$CLOUDFLARED_BIN" tunnel --url "http://127.0.0.1:$PORT" --no-autoupdate >"$LOG_FILE" 2>&1 &
    echo "$!" >"$PID_FILE"
    echo "cloudflared quick tunnel started for http://127.0.0.1:$PORT"
    echo "pid: $(<"$PID_FILE")"
    echo "log: $LOG_FILE"
    ;;
  stop)
    if running; then
      pid="$(<"$PID_FILE")"
      kill "$pid" 2>/dev/null || true
      for _ in {1..20}; do
        if ! kill -0 "$pid" 2>/dev/null; then break; fi
        sleep 0.1
      done
      if kill -0 "$pid" 2>/dev/null; then kill -9 "$pid" 2>/dev/null || true; fi
    fi
    rm -f "$PID_FILE"
    echo "cloudflared quick tunnel stopped"
    ;;
  status)
    if running; then
      echo "cloudflared quick tunnel running (pid $(<"$PID_FILE"))"
    else
      echo "cloudflared quick tunnel not running"
      exit 1
    fi
    ;;
  *)
    echo "usage: $0 {start|stop|status}" >&2
    exit 2
    ;;
esac
