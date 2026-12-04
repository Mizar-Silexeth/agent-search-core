# Python MCP SDK 设计与验证

> 版本：0.3.4  
> 范围：`sdk/python/**`、`.github/workflows/python-test.yml`、本文档。  
> 运行时依赖：0。

## 1. Prior-art 与决策

| 候选 | 许可 | 维护 | 可借鉴点 | 风险 | 结论 |
|---|---|---|---|---|---|
| [modelcontextprotocol/python-sdk](https://github.com/modelcontextprotocol/python-sdk) `77001c96f950` | MIT | 2026-11-05 提交，25k star | stdio 进程生命周期、stderr/stdout drain、bounded terminate/kill、JSON-RPC error 语义 | anyio/httpx/pydantic 等依赖较重，API 为 async | reimplement 最小同步子集，不复制代码 |
| FastMCP / MCP Python 生态 | 多为 MIT/Apache-2.0 | 活跃 | 工具封装与类型化 schema | 依赖树大，超出零依赖目标 | 不 depend |
| 手写逐行 `subprocess` 脚本 | 无第三方代码 | 项目内常见 | 简单 | 容易在 stderr 满管道、超时、进程清理上出错 | 不采用裸脚本；封装成可测试 client |

**决策：reimplement。** 官方 Python SDK 的进程与协议语义过重，而本项目要求零运行时依赖、同步 API、可锁定默认命令。实现保留官方 SDK 的关键安全不变量，但不复制其代码。

官方 SDK 源码证据：

- [`src/mcp/client/stdio.py:142-216`](https://github.com/modelcontextprotocol/python-sdk/blob/77001c96f950/src/mcp/client/stdio.py#L142-L216)：stdout reader、stdin writer、关闭时 drain。
- [`src/mcp/client/stdio.py:250-302`](https://github.com/modelcontextprotocol/python-sdk/blob/77001c96f950/src/mcp/client/stdio.py#L250-L302)：close stdin → bounded wait → terminate process tree → kill。
- [`src/mcp/client/session.py:540-578`](https://github.com/modelcontextprotocol/python-sdk/blob/77001c96f950/src/mcp/client/session.py#L540-L578)：request timeout 与连接关闭错误。

## 2. 默认命令

```text
npx -y github:Mizar-Silexeth/agent-search-core#v0.3.4 mcp
```

命令固定在 `DEFAULT_COMMAND`，不使用 `shell=True`，避免命令注入。调用方可以传入自定义 `command`、`cwd` 与 `env`。

## 3. 架构

```text
AgentSearchMCPClient
  ├─ Popen(stdin/stdout/stderr=PIPE, text=True)
  ├─ stdout reader thread → Queue[JSON-RPC message]
  ├─ stderr reader thread → bounded deque
  ├─ synchronous _request(id, method, params, timeout)
  └─ close(): close stdin → wait → terminate → kill → join threads
```

### 3.1 协议支持

- `initialize`
- `notifications/initialized`
- `tools/list`
- `tools/call`

### 3.2 工具封装

| 方法 | MCP 工具 | 参数 |
|---|---|---|
| `search(query, max_results, kinds)` | `search` | `query / limit / kinds?` |
| `research(query, limit, max_rounds)` | `research` | `query / limit / maxRounds` |
| `fetch(url, max_chars)` | `fetch` | `url / maxChars` |
| `crawl_status()` | `crawl_status` | 无 |

`call_tool()` 默认把文本块中的 JSON 解析为 Python 对象；纯文本保持字符串。`isError:true` 抛出 `MCPToolError`，不会静默当成功返回。

### 3.3 超时与清理

- 每个请求有独立 deadline；超时抛出 `MCPTimeoutError`。
- 超时默认关闭子进程，避免悬挂的 `npx`/node 进程。
- `close()` 幂等：关闭 stdin → 等待 `close_timeout` → terminate → 等待 → kill → 关闭管道 → join reader 线程。
- stderr 独立 drain，保存最近 `stderr_limit` 行，诊断时可用 `stderr_tail()`。

### 3.4 错误类型

- `MCPConnectionError`：进程退出、管道失败。
- `MCPProtocolError`：非法 JSON-RPC、缺少 result。
- `MCPJSONRPCError`：服务器 error object。
- `MCPTimeoutError`：请求超时。
- `MCPToolError`：工具 `isError:true`。

## 4. 单元测试

`python -m unittest discover -s sdk/python/tests -v`：**9/9 PASS**。

覆盖：

1. 默认命令固定到 `v0.3.4`；
2. initialize + tools/list + search；
3. research/fetch/crawl_status 封装；
4. 工具级错误；
5. 超时后子进程被清理；
6. 200KB stderr 连续写入时仍能完成请求；
7. context manager 清理；
8. malformed stdout；
9. 子进程提前退出。

测试只使用本地 mock server，不访问网络。

## 5. 真实 MCP smoke

使用默认命令实际启动 GitHub `v0.3.4`：

```text
server: {"name":"agent-search-core","version":"0.3.4"}
protocolVersion: "2024-11-05"
tools: ["search","fetch","research","crawl_status"]
crawl_status: {"available":true,"state":"ready","persistent":false}
```

真实 `search` + `fetch`：

```text
search_query: {"text":"interop smoke","kinds":["knowledge"],"limit":2}
search_items: 0
search_diagnostics: knowledge_invalid_config（预期的无配置诊断）
fetch_url: "https://example.com/"
fetch_title: "Example Domain"
fetch_chars: 120
```

结果：**PASS**。默认 `npx` 命令、握手、工具发现、search/fetch 封装和真实 HTTPS fetch 均正常。

## 6. CI

`.github/workflows/python-test.yml`：

- Python 3.10 / 3.11 / 3.12 matrix；
- `compileall`；
- `unittest discover`；
- 仅当 `sdk/python/**` 或 workflow 变化时触发。

## 7. 已知限制

- 同步 client 不支持并发请求；`_request_lock` 保证每次只有一个 outstanding request。
- 超时策略是关闭整个子进程，不支持单请求 cancel 后继续复用连接。
- POSIX 使用 `terminate/kill`；Windows 未实现 Job Object 进程树终止。
- 未实现 MCP pagination、roots、sampling、elicitation 或 SSE/streamable HTTP；本 SDK 只覆盖 stdio JSON-RPC 子集。
