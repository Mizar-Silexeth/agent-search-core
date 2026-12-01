# 官方 MCP SDK 互操作验证

> 日期：2026-12-01 UTC  
> 范围：仅新增固定版本 devDependency、官方 SDK stdio 互操作测试与本文档；未修改 runtime 源码。

## 1. Install-admission 结论

**装，且仅作为 devDependency。**

| 项目 | 结果 |
|---|---|
| 包名 | `@modelcontextprotocol/sdk` |
| 固定版本 | `1.32.2` |
| 来源等级 | A：官方 npm tarball，源码可读，MIT |
| tarball | `https://registry.npmjs.org/@modelcontextprotocol/sdk/-/sdk-1.32.2.tgz` |
| integrity | `sha512-SWsVtH/0vULSQStoZ6xxH2K09Li8fXYTMC64ZeogCdpZ3XSi1eCPOByV1OpuJxuI3OcmHhosDWYyii07tpPsLw==` |
| Node | `>=18`，本项目要求 `>=24` |
| 安装位置 | `devDependencies`，不进入运行时依赖 |

### 四查结果

在安装前直接把官方 tarball 读到内存并扫描 701 个文件：

- 抢屏/UI 注册点：0
- 硬编码远程 `fetch(...)` 字面量：0
- 自升级/self-reload 调用：0
- 遥测上报（posthog/sentry/sendBeacon/心跳）：0
- 外联域名主要是 `localhost`、`example.com`、规范/文档站与 npm/GitHub 文档链接；未发现默认主动遥测。

包内 `LICENSE` 为 MIT，`package.json` 声明 `license: MIT`。安装后 `npm ls @modelcontextprotocol/sdk --depth=0` 确认精确为 `1.32.2`，`npm install` 报告 `found 0 vulnerabilities`。

## 2. 互操作测试

新增 [`tests/mcp-sdk-interop.test.mjs`](../../tests/mcp-sdk-interop.test.mjs)：

- 使用官方 `Client`；
- 使用官方 `StdioClientTransport`；
- 启动 `dist/src/mcp/server.js`；
- 完成 `connect()`（内部执行 initialize + initialized 握手）；
- 调用 `listTools()`；
- 调用 `search`；
- 调用 `crawl_status`；
- 断言 server version、四个工具名、search 参数回显、crawl status `available:true/state:ready`；
- 任何 JSON-RPC 或协议错误都会让 `connect/listTools/callTool`  reject，因此成功走到断言即代表官方 SDK 无协议错误。

### 单独测试

```text
$ node --test tests/mcp-sdk-interop.test.mjs
✔ official MCP SDK client interoperates over stdio
ℹ tests 1
ℹ pass 1
ℹ fail 0
```

结果：**PASS**。

### Typecheck

```text
$ npm run typecheck
> tsc -p tsconfig.json --noEmit
```

结果：**PASS**。

## 3. 全量测试状态

官方 SDK 互操作测试在全量运行中 PASS，但当前 `npm test` 为 **208/212 PASS**。4 个失败均在并发新增的 CLI 安全测试：

- `--api-token` 未出现在 CLI help；
- HTTP serve 未实现 Bearer auth；
- HTTP serve 未实现 rate limit；
- HTTP serve 未实现 413 body cap。

这些测试位于 [`tests/cli.test.mjs`](../../tests/cli.test.mjs)，对应 CLI runtime 尚未完成；不属于本任务授权范围，未修改。此前还出现过一次该文件并发编辑导致的临时 `Unexpected end of input`，修复语法后复跑得到上述 4 个功能失败。

`npm run typecheck` 仍为 PASS。待 CLI 线交付后需重跑 `npm test`，并把最终数量补记于此。

## 4. 未修改项

- 未修改 `src/mcp/runtime.ts`；
- 未修改 `src/mcp/server.ts`；
- 未修改 CLI、DSH adapter 或其他 runtime 源码；
- 未发现需要先报告的互操作协议缺陷。
