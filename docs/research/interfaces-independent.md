# v0.2 CLI / MCP / DSH 最终独立复验

> 复验人：bench-agent-search  
> 日期：2026-12-01 UTC  
> 范围：只读源码与测试；复跑 build/typecheck、全量测试、CLI help、真实 MCP fetch、DNS pinning/私网 redirect probe、DSH mapping 与 headless dump-config。  
> 未修改任何源码、配置或 profile；只更新本文档。

## 1. 总结论

**PASS。**

上一轮发现的 `requestPinned()` 未调用 `request.end()` 已修复：

- [`src/mcp/runtime.ts:129-130`](../../src/mcp/runtime.ts#L129-L130) 现在注册错误处理后显式 `request.end()`；
- [`tests/mcp.test.mjs:36-65`](../../tests/mcp.test.mjs#L36-L65) 新增 mock 断言 `end()` 被调用并读取成功响应；
- 真实公网 HTTPS fetch 已实际成功，不再超时。

最终验收：

| 项目 | 结果 |
|---|---|
| `npm run build` | PASS |
| `npm run typecheck` | PASS |
| `npm test` | **204/204 PASS** |
| CLI `--help` | PASS |
| MCP stdio initialize / tools/list / crawl_status | PASS |
| MCP stdio 真实 `fetch https://example.com` | **PASS** |
| 直接 `fetchPublicDocument('https://example.com')` | **PASS** |
| DNS rebinding / pinned lookup probe | PASS |
| 私网 redirect 阻断 probe | PASS |
| DSH summary / URN mapping | PASS |
| DSH headless dump-config | PASS |

## 2. Build / typecheck / 全量测试

```text
$ npm run build
> tsc -p tsconfig.json
PASS

$ npm run typecheck
> tsc -p tsconfig.json --noEmit
PASS

$ npm test
ℹ tests 204
ℹ pass 204
ℹ fail 0
```

新增覆盖可在 [`tests/mcp.test.mjs`](../../tests/mcp.test.mjs) 看到：

- `pinned HTTP request ends the ClientRequest and reads a successful response`
- `pinned lookup ignores the requested hostname and returns the validated address`
- MCP initialize 版本协商
- DSH summary / URN mapping
- MCP stdio `crawl_status.available === true`

## 3. CLI 与 MCP stdio

### 3.1 CLI help

```text
$ node dist/src/cli.js --help
agent-search — local-first evidence search core

Usage:
  agent-search search <query...> [--kinds github,npm,arxiv] [--limit N] [--json]
  agent-search crawl <url> [--depth N] [--json]
  agent-search eval <qrels.json> [--limit N] [--json]
  agent-search serve [--host 127.0.0.1] [--port 0]
```

结果：PASS。

### 3.2 MCP initialize / tools/list / crawl_status

- 不支持版本 `2099-01-01` → 协商为 `2024-11-05`；
- 支持版本 `2025-03-26` → 保留；
- `tools/list` 返回 `search / fetch / research / crawl_status`；
- `crawl_status` 返回 `available:true, state:"ready", isError:false`；
- `fetch http://127.0.0.1/` 返回 `isError:true`，私网阻断。

结果：PASS。

## 4. 真实 MCP fetch 成功路径

### 4.1 直接函数 probe

```text
fetchPublicDocument('https://example.com', { timeoutMs: 5000, maxChars: 300 })
```

实际结果：

```json
{
  "ok": true,
  "elapsedMs": 2125,
  "url": "https://example.com/",
  "title": "Example Domain",
  "contentType": "text/html; charset=utf-8",
  "length": 171,
  "preview": "Example Domain This domain is for use in documentation examples without needing "
}
```

结果：**PASS**。证明 `request.end()` 修复后，真实 HTTPS 请求会发送并完成响应读取。

### 4.2 MCP stdio `tools/call fetch`

发送：

```json
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"fetch","arguments":{"url":"https://example.com","maxChars":300}}}
```

实际响应：

```json
{
  "jsonrpc": "2.0",
  "id": 2,
  "result": {
    "content": [
      {
        "type": "text",
        "text": "{\"url\":\"https://example.com/\",\"title\":\"Example Domain\",\"content\":\"Example Domain This domain is for use in documentation examples without needing permission. This is not a service; avoid relying on it for testing and monitoring purposes.\",\"contentType\":\"text/html; charset=utf-8\",\"truncated\":false}"
      }
    ],
    "isError": false
  }
}
```

结果：**PASS**。MCP 客户端路径的真实 fetch 成功，不再超时。

## 5. DNS pinning 与私网 redirect 安全探针

使用 Node `--experimental-test-module-mocks` 在进程内替换 DNS 与 HTTP(S) request，不写临时文件、不访问真实私网。

### 5.1 pinned lookup 忽略被改写的 hostname

```json
{"probe":"pinned-lookup-ignores-rebound-hostname","ok":true,"directPinned":{"value":"93.184.216.34","family":4}}
```

### 5.2 策略检查与 pinning 之间发生 DNS rebind

- 第一次解析返回公网地址；
- 第二次解析返回 `127.0.0.1`；
- 请求前拒绝。

```json
{"probe":"dns-rebind-between-policy-and-pin","ok":true,"lookupCalls":2,"requestCalls":0}
```

### 5.3 连接使用已固定地址

```json
{"probe":"connection-uses-pinned-address","ok":true,"lookupCalls":2,"requestCalls":1,"pinned":[{"address":"93.184.216.34","family":4}]}
```

连接阶段没有再次解析 DNS。

### 5.4 公网响应 redirect 到私网

```json
{"probe":"private-redirect-blocked-before-second-request","ok":true,"lookupCalls":2,"requestCalls":1}
```

第二次请求未发生。

结论：安全探针全部 **PASS**。

## 6. DSH mapping 与 headless dump-config

### 6.1 Source mapping

- 有 URL + content：保留 URL，`summary = content`，`snippet = snippet`；
- 无 URL：生成稳定 URN，特殊字符正确编码；
- 无 content：`summary` 回退 snippet；
- `apply()` 注册 provider id `agent-search-core`，`available/ready` 为 true。

```json
{
  "probe": "dsh-mapping-and-registration",
  "ok": true,
  "withContent": {"url":"https://example.com/a","title":"A","snippet":"short","summary":"long content"},
  "withoutUrl": {"url":"urn:agent-search-core:mock%20provider:a%2Fb%20c","title":"A","snippet":"short","summary":"short"}
}
```

结果：PASS。

### 6.2 Headless dump-config

```text
$ dsh --profile headless --patch dsh-adapter/cordis.patch.yml --dump-config
```

输出包含：

```yaml
- id: agent-search-core-dsh
  name: '@local/agent-search-core-dsh'
  config:
    limit: 8
    maxChars: 12000
```

结果：PASS。

## 7. 未验证项

1. **真实 DSH `web_search` 调用链**：未在 DSH agent 中实际选中 `agent-search-core` provider 并执行搜索；只验证了 bundle 注册、mapping 和配置加载。
2. **GUI/profile 安装**：未安装或启用 bundle，未修改 profile。
3. **官方 MCP SDK 客户端互操作**：使用原始 JSON-RPC stdio，未用官方 SDK/client。
4. **live provider 搜索质量**：未评估外网搜索质量；本次只验证接口成功路径与安全边界。

## 8. 最终建议

当前 CLI / MCP / DSH 接口验收可以标记 **PASS**。剩余未验证项属于端到端部署与互操作范围，不阻塞本次接口功能验收。
