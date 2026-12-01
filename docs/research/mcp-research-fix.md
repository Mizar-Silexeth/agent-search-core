# MCP Research 运行时集成修复

> 修复时间：2026-11-30（UTC）  
> Task：`task-29`  
> 修改范围：`src/mcp/runtime.ts`、`tests/mcp.test.mjs`、`docs/research/mcp-research-fix.md`

## 1. 根因

`src/mcp/runtime.ts` 的 `research()` 仍使用 v0.2 早期的动态模块查找逻辑：

```ts
const fn = asFunction(module[name])
if (fn !== undefined) return await fn(query, options)
```

它假设 research 模块导出的是 `research(query, options)` 或兼容的旧签名。

当前真实 API 已是：

```ts
runResearch(planner, retriever, query, context, options)
```

因此动态查找会命中 `runResearch`，但把 `query` 字符串当作 `planner`、把 `options` 当作 `retriever`，最终在 `ResearchLoop` 构造阶段失败。

### 复现

```sh
node --input-type=module <<'NODE'
import { research } from './dist/src/mcp/runtime.js'
const orchestrator = { search: async () => ({ items: [], diagnostics: [] }) }
try {
  await research('alpha', { orchestrator, maxRounds: 1 })
} catch (error) {
  console.log(error.message)
}
NODE
```

修复前稳定输出：

```text
planner.plan is required
```

这证明故障不在 provider、网络或 research loop，而在 runtime 的调用契约。

## 2. 修复方案

`research()` 现在显式构造完整依赖链：

1. `DeterministicQueryPlanner`：生成 schema 约束的查询计划；
2. `ResearchPlanner` 适配层：把 `ResearchPlanInput.query` 映射为 `PlannerInput.text/kinds/filters/locale`，并传播 `context.signal`；
3. `retrieverFromSearch(orchestrator)`：把 `SearchOrchestrator.search()` 适配为 `ResearchRetriever.retrieve()`；
4. `coreContext(signal, 'mcp-research')`：创建真实 `SearchContext`；
5. 按真实签名调用：

```ts
runResearch(
  researchPlanner,
  retriever,
  { text: query, limit: options.limit ?? 8 },
  context,
  { maxRounds: options.maxRounds ?? 3 },
)
```

同时移除了 research 路径的 legacy 动态查找与 `single-search-fallback`。research 模块现在是 core 的正式组成部分，不应再通过函数名猜测调用契约。

## 3. 回归测试

在 `tests/mcp.test.mjs` 增加真实 MCP research smoke：

- 通过 `handleRpcMessage()` 调用 `research` tool；
- 使用 mock orchestrator 返回一条可验证 evidence；
- 断言返回真实 `ResearchResult`：
  - `query.text === 'alpha beta'`；
  - `query.limit === 4`；
  - `stopReason === 'coverage_target'`；
  - `rounds.length === 1`；
  - `items.length === 1`；
  - evidence id 为 `research-smoke`；
  - 没有 `single-search-fallback` 的 `strategy` 字段；
  - 没有 `research_unavailable` diagnostic；
  - orchestrator 只被调用一次。

该测试在修复前会稳定失败为 MCP `isError: true`，错误文案为 `planner.plan is required`；修复后通过。

## 4. 验收结果

| 命令 | 结果 |
|---|---|
| `npm run build` | PASS，exit 0 |
| `npm run typecheck` | PASS，exit 0 |
| `node --test tests/mcp.test.mjs` | PASS，8/8 |
| `npm test` | PASS，239/239 |

## 5. 行为变化

### 修复前

- MCP `research` tool 调用立即失败：`planner.plan is required`。
- 动态查找可能误命中 `runResearch`，但参数完全错位。
- 代码表面保留 `single-search-fallback`，实际上无法到达。

### 修复后

- MCP `research` tool 真正执行 `plan → retrieve → assess → refine`。
- `limit` 写入 `SearchQuery`，会传给每一轮检索。
- `maxRounds` 传入 `ResearchLoopOptions`，默认 3。
- 调用方 `AbortSignal` 同时约束 planner、retriever 和 research loop。
- 返回包含 `items/rounds/coverage/stopReason/partial/truncated/stats` 的真实研究结果。

## 6. 后续建议

- 将 `research()` 返回类型从 `unknown` 收紧为 `ResearchResult`，以便 CLI/HTTP/MCP 共享强类型契约。
- 为 HTTP `/research` 增加同样的端到端 smoke，避免未来只覆盖 MCP 而遗漏 HTTP。
- 在 MCP schema 中暴露 `targetCoverage`、`maxChars` 等研究预算前，先补对应边界测试。
