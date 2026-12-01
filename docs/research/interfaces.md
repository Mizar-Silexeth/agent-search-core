# v0.2 interfaces

## 范围

实现 v0.2 的 CLI、MCP stdio Server 与独立 DSH bundle。未引入运行时依赖，因此没有安装 MCP SDK，也不存在新增许可需要审批。

修改文件：

- `src/cli.ts`
- `src/mcp/runtime.ts`
- `src/mcp/server.ts`
- `dsh-adapter/**`
- `tests/cli.test.mjs`
- `tests/mcp.test.mjs`
- `package.json` 的 test script
- 本文档

## CLI

入口：`node dist/src/cli.js`

~~~text
search <query...> [--kinds github,npm,arxiv] [--limit N] [--json]
crawl <url> [--depth N] [--json]
eval <qrels.json> [--limit N] [--json]
serve [--host 127.0.0.1] [--port 0]
~~~

- `search` 通过 `SearchOrchestrator` 调用 core providers。
- `crawl` 优先委托 `src/crawler/index.js`；模块不可用时使用带 SSRF/redirect/timeout/size guard 的单页 fetch fallback。
- `eval` 读取 qrels JSON（数组或 `{cases:[]}`），计算 recall@k、precision@k 与 MRR。
- `serve` 暴露本地 JSON HTTP API：`/health`、`/search`、`/crawl`、`/crawl/status`、`/research`、`/eval`。

## MCP

入口：`node dist/src/mcp/server.js`

实现标准 JSON-RPC 2.0 stdio 传输，支持：

- `initialize`
- `notifications/initialized`
- `ping`
- `tools/list`
- `tools/call`

工具：

- `search`
- `fetch`
- `research`
- `crawl_status`

`fetch` 复用 crawler 的 `assertUrlNetworkPolicy` 与 `classifyIpAddress`：每个初始 URL 与 redirect 都重新解析并固定到已验证的公网地址，连接时通过 pinned lookup 避免 DNS rebinding；公网 HTTP 被拒绝，只允许 HTTPS（显式 localhost 测试由 crawler 策略控制）。`research` 优先委托 `src/research/index.js`，不可用时返回单次搜索 fallback 与 diagnostic。

`initialize` 只协商服务端支持的 `2024-11-05` / `2025-03-26`；不支持版本回落到默认支持版本，不回显任意字符串。`crawl_status` 在 crawler 已实现时返回 `available: true`。

## DSH bundle

目录：`dsh-adapter/`

- Host-only bundle，`inject = ['web']`。
- 将 core 注册为 `ctx.web` provider，id 为 `agent-search-core`。
- 配置：`limit`、`maxChars`、可选 `corePath`。
- 无运行时依赖；core build 懒加载。
- DSH source 的 `summary` 使用 `content ?? snippet`；无 URL 证据使用稳定 `urn:agent-search-core:<provider>:<id>`，不再返回空字符串。
- 包含 en/zh locale、原创 SVG icon 与 detail document。

## 验证

~~~text
node dist/src/cli.js --help                         PASS
MCP stdio initialize + tools/list                   PASS
node --test tests/cli.test.mjs tests/mcp.test.mjs   7/7 PASS
dsh --profile headless --patch dsh-adapter/cordis.patch.yml --dump-config  PASS
npm run build                                       PASS
npm run typecheck                                   PASS
~~~

`npm test` 已改为同时覆盖根目录与子目录测试：`node --test tests/*.test.mjs tests/**/*.test.mjs`。

收尾时按授权修正了两处 core 测试/边界：

- `tests/core.test.mjs` 的 `metadata.providers` 改为集合比较；顺序无语义。
- `src/util.ts` 的字符预算改为 `fixed > budget` 才丢弃，`fixed === budget` 保留一条空 snippet。

最终全量验收：`node --test tests/*.test.mjs tests/**/*.test.mjs` **204/204 PASS**，`npm run build` 与 `npm run typecheck` 均通过。真实 HTTPS probe `https://example.com/` 返回 `Example Domain`，耗时约 1.28s；mock 测试断言 `ClientRequest.end()` 被调用，pinned lookup 在 hostname 改变时仍返回已验证地址。

DSH `--profile web --dump-config` 当前被 unrelated bundle `@deepseek-ai/dsh-experimental-forge-bundle` 缺失阻塞；使用可用的 `headless` profile 加同一 patch overlay 验证通过，未修改任何 profile。
