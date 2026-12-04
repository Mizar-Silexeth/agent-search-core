from __future__ import annotations

import sys
import time
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "src"))

from agent_search_mcp import (  # noqa: E402
    DEFAULT_COMMAND,
    MCPConnectionError,
    MCPProtocolError,
    MCPTimeoutError,
    MCPToolError,
    StdioMCPClient,
)

FIXTURE = ROOT / "tests" / "fixtures" / "mock_mcp_server.py"


def client(**kwargs) -> StdioMCPClient:
    return StdioMCPClient([sys.executable, str(FIXTURE)], **kwargs)


class AgentSearchMCPTests(unittest.TestCase):
    def test_default_command_is_pinned_to_v034(self) -> None:
        self.assertEqual(
            DEFAULT_COMMAND,
            ("npx", "-y", "github:Mizar-Silexeth/agent-search-core#v0.3.4", "mcp"),
        )

    def test_initialize_list_tools_and_search(self) -> None:
        with client() as mcp:
            self.assertEqual(mcp.initialize_result["serverInfo"]["name"], "mock-agent-search")
            self.assertEqual(
                [tool["name"] for tool in mcp.list_tools()],
                ["search", "research", "fetch", "crawl_status"],
            )
            result = mcp.search("local query", max_results=3, kinds=["knowledge"])
            self.assertEqual(result["query"], "local query")
            self.assertEqual(result["items"], [])

    def test_research_fetch_and_crawl_status_wrappers(self) -> None:
        with client(timeout=2) as mcp:
            self.assertEqual(mcp.research("topic", limit=2, max_rounds=1)["strategy"], "mock")
            self.assertEqual(mcp.fetch("https://example.com", max_chars=50)["content"], "mock body")
            self.assertEqual(mcp.crawl_status(), {"available": True, "state": "ready"})

    def test_tool_error_is_not_silently_returned(self) -> None:
        with client() as mcp:
            with self.assertRaises(MCPToolError) as caught:
                mcp.call_tool("tool_error")
            self.assertIn("mock tool failure", str(caught.exception))
            self.assertTrue(caught.exception.result["isError"])

    def test_timeout_closes_child_process(self) -> None:
        mcp = client(timeout=2)
        mcp.connect()
        process = mcp.process
        self.assertIsNotNone(process)
        with self.assertRaises(MCPTimeoutError):
            mcp.call_tool("slow", timeout=0.05)
        self.assertIsNotNone(process)
        self.assertIsNotNone(process.poll())
        mcp.close()

    def test_stderr_is_drained_while_request_is_in_flight(self) -> None:
        with client(timeout=2) as mcp:
            self.assertEqual(mcp.call_tool("stderr", timeout=2), {"ok": True})
            deadline = time.monotonic() + 2
            while not mcp.stderr_tail() and time.monotonic() < deadline:
                time.sleep(0.01)
            tail = mcp.stderr_tail()
            self.assertEqual(len(tail), 1)
            self.assertEqual(len(tail[0]), 200_000)

    def test_context_manager_closes_process(self) -> None:
        with client() as mcp:
            process = mcp.process
            self.assertIsNotNone(process)
            self.assertIsNone(process.poll())
        self.assertIsNotNone(process)
        self.assertIsNotNone(process.poll())

    def test_malformed_stdout_raises_protocol_error(self) -> None:
        mcp = StdioMCPClient(
            [sys.executable, "-c", "print('not-json', flush=True); import time; time.sleep(5)"],
            timeout=1,
        )
        with self.assertRaises(MCPProtocolError):
            mcp.connect()
        mcp.close()

    def test_early_process_exit_raises_connection_error(self) -> None:
        mcp = StdioMCPClient([sys.executable, "-c", "raise SystemExit(0)"], timeout=1)
        with self.assertRaises(MCPConnectionError):
            mcp.connect()
        mcp.close()


if __name__ == "__main__":
    unittest.main()
