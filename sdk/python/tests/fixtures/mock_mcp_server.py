#!/usr/bin/env python3
"""Small newline-delimited JSON-RPC server used only by SDK unit tests."""

from __future__ import annotations

import json
import sys
import time
from typing import Any


def send(payload: dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n")
    sys.stdout.flush()


def main() -> int:
    for line in sys.stdin:
        try:
            message = json.loads(line)
        except json.JSONDecodeError:
            continue
        method = message.get("method")
        if method == "notifications/initialized":
            continue
        request_id = message.get("id")
        params = message.get("params") or {}
        if method == "initialize":
            send({
                "jsonrpc": "2.0",
                "id": request_id,
                "result": {
                    "protocolVersion": params.get("protocolVersion", "2024-11-05"),
                    "capabilities": {"tools": {}},
                    "serverInfo": {"name": "mock-agent-search", "version": "0.3.4"},
                },
            })
        elif method == "tools/list":
            send({
                "jsonrpc": "2.0",
                "id": request_id,
                "result": {"tools": [{"name": name} for name in ("search", "research", "fetch", "crawl_status")]},
            })
        elif method == "tools/call":
            name = params.get("name")
            arguments = params.get("arguments") or {}
            if name == "slow":
                time.sleep(0.25)
            if name == "stderr":
                sys.stderr.write("x" * 200_000 + "\n")
                sys.stderr.flush()
            if name == "tool_error":
                send({
                    "jsonrpc": "2.0",
                    "id": request_id,
                    "result": {"content": [{"type": "text", "text": "mock tool failure"}], "isError": True},
                })
                continue
            payloads = {
                "search": {"query": arguments.get("query"), "items": [], "diagnostics": []},
                "research": {"query": arguments.get("query"), "strategy": "mock"},
                "fetch": {"url": arguments.get("url"), "content": "mock body"},
                "crawl_status": {"available": True, "state": "ready"},
                "stderr": {"ok": True},
            }
            send({
                "jsonrpc": "2.0",
                "id": request_id,
                "result": {"content": [{"type": "text", "text": json.dumps(payloads.get(name, {"ok": True}))}], "isError": False},
            })
        elif method == "ping":
            send({"jsonrpc": "2.0", "id": request_id, "result": {}})
        else:
            send({"jsonrpc": "2.0", "id": request_id, "error": {"code": -32601, "message": "not found"}})
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
