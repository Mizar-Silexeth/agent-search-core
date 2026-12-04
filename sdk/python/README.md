# agent-search-mcp (Python)

零运行时依赖的同步 MCP stdio 客户端，用于调用 `agent-search-core` 的 `mcp` 命令。

## 安装

```bash
pip install agent-search-mcp==0.3.4
```

也可以直接从源码使用：

```bash
PYTHONPATH=sdk/python/src python -c "import agent_search_mcp; print(agent_search_mcp.__version__)"
```

## 默认启动命令

```text
npx -y github:Mizar-Silexeth/agent-search-core#v0.3.4 mcp
```

客户端默认使用上述命令，并通过 stdin/stdout 发送逐行 JSON-RPC 2.0。stderr 由独立线程持续 drain，避免服务器写满管道造成死锁。

## 用法

```python
from agent_search_mcp import StdioMCPClient

with StdioMCPClient(timeout=30) as client:
    print(client.initialize_result["serverInfo"])
    print([tool["name"] for tool in client.list_tools()])

    results = client.search("site:github.com searxng mcp", max_results=5)
    status = client.crawl_status()
    page = client.fetch("https://example.com", max_chars=20_000)
    report = client.research("compare local search stacks", limit=5, max_rounds=3)
```

`search / research / fetch / crawl_status` 返回工具文本中的 JSON 对象；如果工具返回纯文本，则返回字符串。工具级 `isError: true` 会抛出 `MCPToolError`。

## 自定义命令

```python
from agent_search_mcp import StdioMCPClient

client = StdioMCPClient(
    ["node", "dist/src/mcp/server.js"],
    cwd="/path/to/agent-search-core",
    env={"NODE_ENV": "test"},
    timeout=10,
)
client.connect()
try:
    print(client.crawl_status())
finally:
    client.close()
```

## 错误与清理

- `MCPTimeoutError`：请求超时；默认关闭子进程，避免悬挂。
- `MCPConnectionError`：进程退出或管道失败。
- `MCPProtocolError`：服务器输出非法 JSON-RPC。
- `MCPJSONRPCError`：服务器返回 JSON-RPC error。
- `MCPToolError`：工具返回 `isError: true`。

`close()` 是幂等的：关闭 stdin → 等待 → terminate → kill → 关闭管道并 join reader 线程。也可以使用 `with` 自动清理。

## 开发

```bash
python -m unittest discover -s sdk/python/tests -v
```

测试只使用 Python 标准库和本地 mock server，不访问网络。
