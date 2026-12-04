"""Zero-dependency synchronous MCP client for agent-search-core."""

from .client import (
    DEFAULT_COMMAND,
    AgentSearchClient,
    MCPConnectionError,
    MCPError,
    MCPJSONRPCError,
    MCPProtocolError,
    MCPTimeoutError,
    MCPToolError,
    StdioMCPClient,
)

__all__ = [
    "DEFAULT_COMMAND",
    "AgentSearchClient",
    "MCPConnectionError",
    "MCPError",
    "MCPJSONRPCError",
    "MCPProtocolError",
    "MCPTimeoutError",
    "MCPToolError",
    "StdioMCPClient",
]

__version__ = "0.3.4"
