# Core hardening 独立复验

- 复验日期：2026-11-30
- 复验范围：`src/types.ts`、`src/util.ts`、`src/orchestrator.ts`、`src/registry.ts`、`src/index.ts`、`tests/core.test.mjs`
- 约束：未修改源码、测试或 package.json；按指令运行 build 以刷新 `dist/`，唯一新增文档为本文件
- 总结论：**PASS**

## 1. 命令级验收

| 命令 | 结果 | 证据 |
|---|---|---|
| `npm run build` | **PASS** | 退出码 0；`tsc -p tsconfig.json` 无错误 |
| `npm test` | **PASS** | 116 tests，116 pass，0 fail，0 cancelled，0 skipped |
| `npm run typecheck` | **PASS** | 退出码 0；`tsc -p tsconfig.json --noEmit` 无错误 |

测试入口从 `../dist/src/index.js` 导入（[tests/core.test.mjs:23](<../../tests/core.test.mjs#L23>)），因此本轮先 build 再 test，避免验证旧构建产物。

## 2. Inline probe 验收

探针直接导入 `./dist/src/index.js`，使用独立构造的 provider/evidence，不依赖测试文件中的 helper。

### F-01：跨 provider 分数饿死 — **PASS**

构造 10 条 GitHub evidence，score 为 1000–991；arXiv/npm/knowledge 各 1 条，score 分别为 0.01/0.5/0.8。

- 按原始 score 排序的前 4 条 provider：`['github','github','github','github']`
- 经 `SearchOrchestrator` RRF 融合并取前 4 条后的 provider 集合：`['arxiv','github','knowledge','npm']`
- 返回条数：4

结论：低分尺度 provider 没有被 GitHub 高分条目饿死。

源码证据：

- RRF 按 provider 内部排名融合，不直接比较跨 provider 原始分数：[src/util.ts:139–171](<../../src/util.ts#L139-L171>)
- item/query limit 在融合之后应用：[src/orchestrator.ts:152–167](<../../src/orchestrator.ts#L152-L167>)

### F-02：citation 混源 — **PASS**

构造同 kind、同 canonical URL 的两条证据：

- `alpha`：`content = 'alpha verified source'`，citation quote 为 `alpha`
- `beta`：`content = 'beta verified source with more detail'`，citation quote 为 `beta`

`dedupeEvidence([alpha, beta])` 结果：

- 合并后条数：1
- 赢家 provider：`beta`
- 赢家 content：`beta verified source with more detail`
- 赢家 citations：`[{ quote: 'beta' }]`
- `metadata.providers`：`['alpha','beta']`
- content 不含 `alpha`
- 同 URL 改为 `kind: 'docs'` 后保留为 2 条，不再跨 kind 去重

结论：重复组只原子选择一个赢家，未拼接不同来源的 content/citations。

源码证据：

- 去重键为 `kind + canonicalUrl`：[src/util.ts:40–45](<../../src/util.ts#L40-L45>)
- citation 校验与非法证据剥离：[src/util.ts:47–87](<../../src/util.ts#L47-L87>)
- 原子赢家选择，仅合并 `metadata.providers`：[src/util.ts:101–130](<../../src/util.ts#L101-L130>)

### F-07：hanging provider deadline — **PASS**

provider 返回永不 resolve 的 Promise，且不监听 AbortSignal；orchestrator `deadlineMs = 30`。

结果：

- 耗时：31ms
- `items.length = 0`
- `truncated = true`
- diagnostics 包含两条 `deadline_exceeded`：provider 级与 core 级

结论：即使 provider 忽略 signal，全局 deadline 仍能截断并返回部分结果。

源码证据：

- 定时器与合并 AbortSignal：[src/orchestrator.ts:83–98](<../../src/orchestrator.ts#L83-L98>)
- `raceWithSignal` 包裹 provider promise：[src/orchestrator.ts:100–104](<../../src/orchestrator.ts#L100-L104>)、[src/orchestrator.ts:239–255](<../../src/orchestrator.ts#L239-L255>)
- deadline diagnostic 与 `truncated`：[src/orchestrator.ts:135–150](<../../src/orchestrator.ts#L135-L150>)、[src/orchestrator.ts:170–175](<../../src/orchestrator.ts#L170-L175>)

### Diagnostic cap — **PASS**

provider 返回 5 条 diagnostics。

- `maxDiagnostics = 2`：返回 2 条；最后一条为 `diagnostics_budget_exceeded`，`metadata.observed = 5`
- `maxDiagnostics = 1`：返回 1 条；唯一一条为 `diagnostics_budget_exceeded`

结论：diagnostic 数量严格受限，并保留汇总诊断。

源码证据：[src/orchestrator.ts:216–237](<../../src/orchestrator.ts#L216-L237>)

### ProviderError code 保留 — **PASS**

provider 抛出：

```js
new ProviderError('origin', 'rate_limited', 'slow down', true)
```

最终 diagnostic：

```json
{
  "level": "error",
  "code": "rate_limited",
  "message": "slow down",
  "provider": "origin",
  "retryable": true,
  "metadata": { "retryable": true }
}
```

结论：`code`、`retryable`、`provider`、`message` 均保留，没有被统一改写成 `provider_failed`。

源码证据：

- `ProviderError` 字段定义：[src/types.ts:109–120](<../../src/types.ts#L109-L120>)
- orchestrator 捕获与保留：[src/orchestrator.ts:185–200](<../../src/orchestrator.ts#L185-L200>)

## 3. 最终判定

| 验收项 | 判定 |
|---|---|
| build | PASS |
| 116 条测试 | PASS |
| typecheck | PASS |
| F-01 分数饿死 | PASS |
| F-02 citation 混源 | PASS |
| F-07 hanging provider deadline | PASS |
| diagnostic cap | PASS |
| ProviderError code 保留 | PASS |

**Overall：PASS。** 本轮未发现需要阻断交付的回归。
