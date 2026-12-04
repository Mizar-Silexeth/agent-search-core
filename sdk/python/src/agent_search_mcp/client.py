"""Synchronous, zero-dependency MCP stdio client.

The client speaks newline-delimited JSON-RPC 2.0 on a child process's
stdin/stdout. A reader thread demultiplexes responses, while a dedicated
stderr thread continuously drains the child's stderr pipe so a verbose server
cannot deadlock on a full pipe.
"""

from __future__ import annotations

import json
import os
import queue
import subprocess
import threading
import time
from collections import deque
from typing import Any, Mapping, Sequence

DEFAULT_COMMAND: tuple[str, ...] = (
    "npx",
    "-y",
    "github:Mizar-Silexeth/agent-search-core#v0.3.4",
    "mcp",
)
DEFAULT_PROTOCOL_VERSION = "2024-11-05"
DEFAULT_TIMEOUT_SECONDS = 30.0


class MCPError(Exception):
    """Base class for SDK errors."""


class MCPConnectionError(MCPError):
    """The child process exited or a pipe failed."""


class MCPProtocolError(MCPError):
    """The server emitted malformed JSON-RPC."""


class MCPTimeoutError(MCPError):
    """A request exceeded its deadline."""


class MCPJSONRPCError(MCPError):
    """The server returned a JSON-RPC error object."""

    def __init__(self, code: int, message: str, data: Any = None) -> None:
        super().__init__(f"JSON-RPC error {code}: {message}")
        self.code = code
        self.message = message
        self.data = data


class MCPToolError(MCPError):
    """An MCP tool returned ``isError: true``."""

    def __init__(self, message: str, result: Mapping[str, Any] | None = None) -> None:
        super().__init__(message)
        self.result = dict(result or {})


def _json_line(payload: Mapping[str, Any]) -> str:
    return json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n"


class StdioMCPClient:
    """A small synchronous MCP stdio client.

    Example:
        with StdioMCPClient() as client:
            tools = client.list_tools()
            result = client.search("agent search", max_results=3)
    """

    def __init__(
        self,
        command: Sequence[str] | None = None,
        *,
        cwd: str | os.PathLike[str] | None = None,
        env: Mapping[str, str] | None = None,
        timeout: float = DEFAULT_TIMEOUT_SECONDS,
        stderr_limit: int = 100,
        close_timeout: float = 2.0,
    ) -> None:
        if command is not None and len(command) == 0:
            raise ValueError("command must not be empty")
        if timeout <= 0:
            raise ValueError("timeout must be positive")
        if close_timeout <= 0:
            raise ValueError("close_timeout must be positive")
        if stderr_limit < 1:
            raise ValueError("stderr_limit must be at least 1")

        self.command: tuple[str, ...] = tuple(command) if command is not None else DEFAULT_COMMAND
        self.cwd = os.fspath(cwd) if cwd is not None else None
        self.env = os.environ.copy()
        if env:
            self.env.update({str(key): str(value) for key, value in env.items()})
        self.timeout = float(timeout)
        self.close_timeout = float(close_timeout)
        self.stderr_limit = int(stderr_limit)

        self._process: subprocess.Popen[str] | None = None
        self._reader_thread: threading.Thread | None = None
        self._stderr_thread: threading.Thread | None = None
        self._incoming: queue.Queue[dict[str, Any] | BaseException | None] = queue.Queue()
        self._stderr_lines: deque[str] = deque(maxlen=self.stderr_limit)
        self._write_lock = threading.Lock()
        self._request_lock = threading.Lock()
        self._state_lock = threading.Lock()
        self._next_id = 1
        self._closed = False
        self._initialize_result: dict[str, Any] | None = None

    @property
    def process(self) -> subprocess.Popen[str] | None:
        return self._process

    @property
    def initialize_result(self) -> dict[str, Any] | None:
        return self._initialize_result

    def start(self) -> None:
        """Spawn the child process and start pipe-draining threads."""
        with self._state_lock:
            if self._closed:
                raise MCPConnectionError("client is closed")
            if self._process is not None:
                return
            try:
                self._process = subprocess.Popen(
                    self.command,
                    stdin=subprocess.PIPE,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    text=True,
                    encoding="utf-8",
                    errors="replace",
                    bufsize=1,
                    cwd=self.cwd,
                    env=self.env,
                    shell=False,
                )
            except OSError as error:
                raise MCPConnectionError(f"failed to start {self.command[0]!r}: {error}") from error

            assert self._process.stdin is not None
            assert self._process.stdout is not None
            assert self._process.stderr is not None
            self._reader_thread = threading.Thread(
                target=self._read_stdout,
                name="agent-search-mcp-stdout",
                daemon=True,
            )
            self._stderr_thread = threading.Thread(
                target=self._read_stderr,
                name="agent-search-mcp-stderr",
                daemon=True,
            )
            self._reader_thread.start()
            self._stderr_thread.start()

    def connect(self) -> dict[str, Any]:
        """Spawn, initialize, and send the initialized notification."""
        self.start()
        try:
            result = self.initialize()
            self._send(
                "notifications/initialized",
                {},
                notification=True,
            )
            return result
        except BaseException:
            self.close()
            raise

    def initialize(self) -> dict[str, Any]:
        if self._initialize_result is not None:
            return self._initialize_result
        if self._process is None:
            raise MCPConnectionError("client is not connected")
        result = self._request(
            "initialize",
            {
                "protocolVersion": DEFAULT_PROTOCOL_VERSION,
                "capabilities": {},
                "clientInfo": {"name": "agent-search-python-sdk", "version": "0.3.4"},
            },
        )
        if not isinstance(result, dict):
            raise MCPProtocolError("initialize result must be an object")
        if not isinstance(result.get("protocolVersion"), str):
            raise MCPProtocolError("initialize result is missing protocolVersion")
        if not isinstance(result.get("serverInfo"), dict):
            raise MCPProtocolError("initialize result is missing serverInfo")
        self._initialize_result = result
        return result

    def list_tools(self, *, timeout: float | None = None) -> list[dict[str, Any]]:
        result = self._request("tools/list", {}, timeout=timeout)
        if not isinstance(result, dict) or not isinstance(result.get("tools"), list):
            raise MCPProtocolError("tools/list result must contain a tools array")
        return [item for item in result["tools"] if isinstance(item, dict)]

    def call_tool_raw(
        self,
        name: str,
        arguments: Mapping[str, Any] | None = None,
        *,
        timeout: float | None = None,
    ) -> dict[str, Any]:
        if not name:
            raise ValueError("tool name must not be empty")
        result = self._request(
            "tools/call",
            {"name": name, "arguments": dict(arguments or {})},
            timeout=timeout,
        )
        if not isinstance(result, dict):
            raise MCPProtocolError("tools/call result must be an object")
        return result

    def call_tool(
        self,
        name: str,
        arguments: Mapping[str, Any] | None = None,
        *,
        timeout: float | None = None,
    ) -> Any:
        """Call a tool and decode its first JSON text payload when possible."""
        result = self.call_tool_raw(name, arguments, timeout=timeout)
        text = self._tool_text(result)
        if result.get("isError") is True:
            raise MCPToolError(text or "MCP tool returned isError=true", result)
        if text == "":
            return result
        try:
            return json.loads(text)
        except json.JSONDecodeError:
            return text

    def search(
        self,
        query: str,
        *,
        max_results: int = 8,
        kinds: Sequence[str] | None = None,
        timeout: float | None = None,
    ) -> Any:
        if not query or not query.strip():
            raise ValueError("query must not be empty")
        if max_results < 1:
            raise ValueError("max_results must be at least 1")
        arguments: dict[str, Any] = {"query": query, "limit": max_results}
        if kinds is not None:
            arguments["kinds"] = list(kinds)
        return self.call_tool("search", arguments, timeout=timeout)

    def research(
        self,
        query: str,
        *,
        limit: int = 8,
        max_rounds: int = 3,
        timeout: float | None = None,
    ) -> Any:
        if not query or not query.strip():
            raise ValueError("query must not be empty")
        if limit < 1:
            raise ValueError("limit must be at least 1")
        if max_rounds < 1:
            raise ValueError("max_rounds must be at least 1")
        return self.call_tool(
            "research",
            {"query": query, "limit": limit, "maxRounds": max_rounds},
            timeout=timeout,
        )

    def fetch(
        self,
        url: str,
        *,
        max_chars: int = 200_000,
        timeout: float | None = None,
    ) -> Any:
        if not url or not url.strip():
            raise ValueError("url must not be empty")
        if max_chars < 1:
            raise ValueError("max_chars must be at least 1")
        return self.call_tool("fetch", {"url": url, "maxChars": max_chars}, timeout=timeout)

    def crawl_status(self, *, timeout: float | None = None) -> Any:
        return self.call_tool("crawl_status", {}, timeout=timeout)

    def stderr_tail(self) -> list[str]:
        with self._state_lock:
            return list(self._stderr_lines)

    def _send(self, method: str, params: Mapping[str, Any], *, notification: bool = False) -> int | None:
        if self._closed:
            raise MCPConnectionError("client is closed")
        process = self._process
        if process is None or process.stdin is None:
            raise MCPConnectionError("client is not connected")

        with self._write_lock:
            if notification:
                request_id = None
            else:
                request_id = self._next_id
                self._next_id += 1
            payload: dict[str, Any] = {"jsonrpc": "2.0", "method": method, "params": dict(params)}
            if request_id is not None:
                payload["id"] = request_id
            try:
                process.stdin.write(_json_line(payload))
                process.stdin.flush()
            except (BrokenPipeError, OSError, ValueError) as error:
                raise MCPConnectionError(f"failed to write to MCP server: {error}") from error
            return request_id

    def _request(
        self,
        method: str,
        params: Mapping[str, Any],
        *,
        timeout: float | None = None,
    ) -> Any:
        request_timeout = self.timeout if timeout is None else float(timeout)
        if request_timeout <= 0:
            raise ValueError("timeout must be positive")

        with self._request_lock:
            request_id = self._send(method, params)
            assert request_id is not None
            deadline = time.monotonic() + request_timeout
            while True:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    self.close()
                    raise MCPTimeoutError(
                        f"MCP request {method!r} timed out after {request_timeout:g}s; child process closed"
                    )
                try:
                    message = self._incoming.get(timeout=remaining)
                except queue.Empty:
                    self.close()
                    raise MCPTimeoutError(
                        f"MCP request {method!r} timed out after {request_timeout:g}s; child process closed"
                    )
                if message is None:
                    raise MCPConnectionError(
                        f"MCP server closed stdout during {method!r}; stderr: {self._stderr_summary()}"
                    )
                if isinstance(message, BaseException):
                    raise message
                if message.get("id") != request_id:
                    continue
                if "error" in message:
                    error = message["error"]
                    if not isinstance(error, dict):
                        raise MCPProtocolError("JSON-RPC error must be an object")
                    code = error.get("code")
                    error_message = error.get("message")
                    if not isinstance(code, int) or not isinstance(error_message, str):
                        raise MCPProtocolError("JSON-RPC error is missing code/message")
                    raise MCPJSONRPCError(code, error_message, error.get("data"))
                if "result" not in message:
                    raise MCPProtocolError("JSON-RPC response is missing result")
                return message["result"]

    def _read_stdout(self) -> None:
        process = self._process
        if process is None or process.stdout is None:
            self._incoming.put(None)
            return
        try:
            for line in process.stdout:
                stripped = line.strip()
                if stripped == "":
                    continue
                try:
                    message = json.loads(stripped)
                except json.JSONDecodeError as error:
                    self._incoming.put(MCPProtocolError(f"invalid JSON from MCP server: {error}; line={stripped[:200]!r}"))
                    return
                if not isinstance(message, dict):
                    self._incoming.put(MCPProtocolError("MCP stdout message must be a JSON object"))
                    return
                self._incoming.put(message)
        except (OSError, ValueError) as error:
            if not self._closed:
                self._incoming.put(MCPConnectionError(f"failed to read MCP stdout: {error}"))
        finally:
            self._incoming.put(None)

    def _read_stderr(self) -> None:
        process = self._process
        if process is None or process.stderr is None:
            return
        try:
            for line in process.stderr:
                with self._state_lock:
                    self._stderr_lines.append(line.rstrip("\n"))
        except (OSError, ValueError):
            return

    @staticmethod
    def _tool_text(result: Mapping[str, Any]) -> str:
        content = result.get("content")
        if not isinstance(content, list):
            return ""
        texts: list[str] = []
        for item in content:
            if not isinstance(item, dict) or item.get("type") != "text":
                continue
            text = item.get("text")
            if isinstance(text, str):
                texts.append(text)
        return "\n".join(texts)

    def _stderr_summary(self) -> str:
        lines = self.stderr_tail()
        return " | ".join(lines[-5:]) if lines else "(empty)"

    def close(self) -> None:
        """Close pipes, terminate the child, and join both reader threads."""
        with self._state_lock:
            if self._closed:
                return
            self._closed = True
            process = self._process
            reader = self._reader_thread
            stderr_reader = self._stderr_thread

        if process is not None:
            if process.stdin is not None:
                try:
                    process.stdin.close()
                except (OSError, ValueError):
                    pass
            try:
                process.wait(timeout=self.close_timeout)
            except subprocess.TimeoutExpired:
                try:
                    process.terminate()
                except OSError:
                    pass
                try:
                    process.wait(timeout=self.close_timeout)
                except subprocess.TimeoutExpired:
                    try:
                        process.kill()
                    except OSError:
                        pass
                    try:
                        process.wait(timeout=self.close_timeout)
                    except subprocess.TimeoutExpired:
                        pass
            for stream in (process.stdout, process.stderr):
                if stream is not None:
                    try:
                        stream.close()
                    except (OSError, ValueError):
                        pass

        current = threading.current_thread()
        for thread in (reader, stderr_reader):
            if thread is not None and thread is not current:
                thread.join(timeout=self.close_timeout)
        self._incoming.put(None)

    def __enter__(self) -> StdioMCPClient:
        self.connect()
        return self

    def __exit__(self, exc_type: Any, exc: Any, traceback: Any) -> None:
        self.close()


AgentSearchClient = StdioMCPClient
