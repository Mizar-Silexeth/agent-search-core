# DSH 安装链与 GUI 本地 bundle 安装验证

- 日期：2026-12-01
- 验证人：`search-stack-auditor`
- 约束：未修改生产 `web` profile；未修改 `dsh-adapter` 源码；只创建隔离 profile 与一次性验证插件。

## 结论

**PASS。**

1. 官方 `dsh plugin add` 可把 `dsh-adapter` 安装进隔离 profile。
2. `dump-config` 能看到 bundle 行，隔离 profile 可选中 `agent-search-core`。
3. 真实 `ctx.web.search` 调用成功返回 3 条 arXiv 来源。
4. 新版官方 GUI 插件管理器可通过本地目录安装 bundle，详情页、图标、locale 与启用状态均正常。

## 1. 隔离 profile

创建了两个互不影响的隔离 profile：

- `<isolated-profile>/agent-search-install-20261201`：headless，用于官方 CLI 安装与真实 web_search。
- `<isolated-profile>/agent-search-gui-install-20261201`：web GUI，用于插件管理器本地安装。

初始化命令：

~~~text
dsh --profile agent-search-install-20261201 --from-default-profile headless --dump-config
EXIT_CODE=0

dsh --profile agent-search-gui-install-20261201 --from-default-profile web --dump-config
EXIT_CODE=0
~~~

生产 profile 检查：

~~~text
grep agent-search-core-dsh <production-profile>/package.json
grep agent-search-core-dsh <production-profile>/cordis.patch.yml
=> no matches
~~~

## 2. 官方 CLI 安装链

命令：

~~~text
dsh plugin --profile agent-search-install-20261201 add \
  <repo-root>/dsh-adapter
~~~

原始输出：

~~~text
dependencies:
+ @local/agent-search-core-dsh link:<repo-root>/dsh-adapter

Already up to date
Done in 2.5s using pnpm v11.24.0
~~~

安装后的隔离 `package.json`：

~~~json
"dependencies": {
  "@local/agent-search-core-dsh": "link:<repo-root>/dsh-adapter"
},
"dsh": {
  "profile": {
    "bundles": [
      "@deepseek-ai/dsh-base",
      "@deepseek-ai/dsh-headless",
      "@local/agent-search-core-dsh"
    ]
  }
}
~~~

symlink 验证：

~~~text
<isolated-profile>/agent-search-install-20261201/node_modules/@local/agent-search-core-dsh
-> ../../../../../local-workspace/项目源码/agent-search-core/dsh-adapter
~~~

## 3. dump-config 与 provider 选择

在隔离 headless profile 的 `cordis.patch.yml` 中只覆盖搜索 provider：

~~~yaml
- id: web
  config:
    searchProvider: agent-search-core
    fetchProvider: http
~~~

`dsh --profile agent-search-install-20261201 --dump-config` 原始相关行：

~~~yaml
- id: web
  name: '@deepseek-ai/dsh-web'
  config:
    searchProvider: agent-search-core
    fetchProvider: http

# == @local/agent-search-core-dsh
- id: agent-search-core-dsh
  name: '@local/agent-search-core-dsh'
  config:
    limit: 8
    maxChars: 12000
~~~

## 4. 真实 web_search 调用

隔离环境没有模型 API key，因此没有用模型间接触发；在隔离 headless profile 中安装了一个一次性验证插件，直接在 DSH 运行时调用：

~~~ts
ctx.web.search({ query: 'attention is all you need', maxResults: 3 }, signal)
~~~

这仍然走完整 DSH `ctx.web` → 选定 provider → adapter → core → provider 链路，不是 mock。

验证插件只写入隔离 profile：

- `<isolated-profile>/agent-search-install-20261201/verify-web-plugin/`

运行命令：

~~~text
VERIFY_QUERY='attention is all you need' \
  dsh --profile agent-search-install-20261201 "verify web_search"
EXIT_CODE=0
~~~

结果文件 `/tmp/agent-search-web-search-result.json` 摘要：

~~~json
{
  "ok": true,
  "result": {
    "sources": [
      {
        "url": "https://arxiv.org/abs/2604.21816v1",
        "title": "Tool Attention Is All You Need: Dynamic Tool Gating and Lazy Schema Loading for Eliminating the MCP/Tools Tax in Scalable Agentic Workflows"
      },
      {
        "url": "https://arxiv.org/abs/1706.03762v7",
        "title": "Attention Is All You Need"
      },
      {
        "url": "https://arxiv.org/abs/2104.04692v3",
        "title": "Not All Attention Is All You Need"
      }
    ],
    "truncated": false
  }
}
~~~

同一调用也返回了预期 diagnostic：GitHub/npm 超时、docs/site/news/knowledge 未配置；arXiv 成功返回 3 条。因为没有配置 `GITHUB_TOKEN`，GitHub code search 被明确跳过。最终 `sources` 非空，证明 adapter 已注册并被 DSH 选中。

## 5. GUI 插件管理器本地安装

### 5.1 GUI 运行时

全局 `dsh` 为 0.1.5-rc.2，默认 web-app 不含新版官方 Plugins 页；生产 `web` profile 当前还缺少 unrelated bundle `@deepseek-ai/dsh-experimental-forge-bundle`，因此没有修改或重启生产 profile。

GUI 验证使用 DSH 源 checkout 的官方 CLI（0.2.2-rc.5）：

~~~text
node --import tsx/esm apps/cli/src/bin.ts \
  --profile agent-search-gui-install-20261201 \
  --no-open --host 127.0.0.1 --port 8765 \
  --trusted-host 127.0.0.1:8765
~~~

该 profile 已链接官方 `@deepseek-ai/dsh-client-ui-plugin-manager` 源包（MIT），仅用于提供 GUI 插件管理器；未改其源码。

### 5.2 Playwright 安装

打开隔离 GUI 后进入「插件 → 添加插件」，输入本地目录：

~~~text
<repo-root>/dsh-adapter
~~~

GUI 安装完成弹窗原始内容：

~~~text
状态：已安装
包名：@local/agent-search-core-dsh
来源：本地目录
版本：0.2.0

$ pnpm add <repo-root>/dsh-adapter --registry=https://registry.npmmirror.com/
✓ Lockfile passes supply-chain policies
+ @local/agent-search-core-dsh link:<repo-root>/dsh-adapter
Already up to date
Done in 2.8s using pnpm v11.24.0
~~~

完整 GUI 安装日志：

~~~text
<isolated-profile>/agent-search-gui-install-20261201/.plugin-manager/logs/operation-9lJ0ht/pnpm.log
~~~

### 5.3 详情、locale 与图标

详情页 accessibility snapshot：

~~~text
heading: Agent Search Core
version: v0.2.0
package: @local/agent-search-core-dsh
description: 将本地优先、证据驱动的 agent-search-core 注册为 DSH 网页搜索 provider。

详细介绍：
- Agent Search Core DSH adapter
- Configuration
  - limit
  - maxChars
  - corePath

包含的组件：
- Agent Search Core
- 运行中
~~~

图标 DOM 验证：

~~~json
{
  "complete": true,
  "naturalWidth": 150,
  "naturalHeight": 150,
  "src": "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmci..."
}
~~~

图标不是 fallback：`src` 是 bundle 内 `icon.svg` 的 data URI，且浏览器已成功解码。

启用后组件状态：

~~~text
switch "启用 Agent Search Core" [checked]
共 1 个 · 1 运行中
~~~

### 5.4 GUI 安装后的 dump-config

~~~text
node --import tsx/esm apps/cli/src/bin.ts \
  --profile agent-search-gui-install-20261201 --dump-config
EXIT_CODE=0
~~~

相关行：

~~~yaml
- id: ui-plugin-manager
  name: '@deepseek-ai/dsh-client-ui-plugin-manager'

# == @local/agent-search-core-dsh
- id: agent-search-core-dsh
  name: '@local/agent-search-core-dsh'
  config:
    limit: 8
    maxChars: 12000
~~~

## 6. 最终状态

- 官方 CLI 安装：PASS
- dump-config：PASS
- provider 注册与真实 web_search：PASS（3 条真实 arXiv 来源）
- GUI 本地目录安装：PASS
- GUI 详情页：PASS
- GUI locale：PASS
- GUI 图标解码：PASS
- GUI 启用与运行状态：PASS
- 生产 `web` profile：未修改
- `dsh-adapter` 源码：未修改
