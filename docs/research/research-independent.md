# Research Loop 独立验收

- 日期：2026-12-01
- 验收人：bench-retrieval（独立复核，未改源码）
- 对象：v0.2 `src/research/`
- 结论：**PASS（原 FAIL 项已修复并复验）**

## 1. 验收范围与方法

阅读：

- `docs/research/research-loop.md`
- `src/research/types.ts`
- `src/research/coverage.ts`
- `src/research/loop.ts`
- `src/research/index.ts`
- `tests/research.test.mjs`

执行：

```bash
node --test tests/research.test.mjs
node --test tests/research.test.mjs tests/retrieval.test.mjs
npm run build
npm run typecheck
npm test
```

另用本地 mock 独立 probe：

1. 正常多轮 plan → retrieve → assess → refine；
2. 无新证据停止；
3. deadline partial；
4. char budget；
5. `hybridRetrieverToResearch` adapter；
6. 畸形 plan；
7. 畸形 retriever 返回。

## 2. 通过的证据

### 2.1 命令结果

| 命令 | 结果 |
|---|---|
| `node --test tests/research.test.mjs` | **13/13 PASS** |
| `node --test tests/research.test.mjs tests/retrieval.test.mjs tests/v2-integration.test.mjs` | **23/23 PASS** |
| `npm run build` | **PASS，exit 0** |
| `npm run typecheck` | **PASS，exit 0** |

### 2.2 独立 probe

| Probe | 实际结果 | 判定 |
|---|---|---|
| 正常多轮 | `stopReason=coverage_target`，2 轮，2 条证据 | PASS |
| 无新证据 | `stopReason=no_new_evidence`，2 轮，`newEvidence=[1,0]` | PASS |
| deadline partial | `stopReason=deadline`，`partial=true`，保留首轮 1 条证据，约 63ms 返回 | PASS |
| char budget | `stopReason=char_budget`，`truncated=true`，保留 1 条且不超预算 | PASS |
| HybridRetriever adapter | `stopReason=coverage_target`，正确映射 `id/provider/sources` | PASS |

正常路径、停止路径、预算路径与 adapter 均符合文档。

## 3. 原失败项与修复复验

### 3.1 畸形 plan 会直接抛出，而不是返回 diagnostic

Probe：

```js
const planner = {
  async plan() {
    return { queries: ['alpha'] }
  },
}
const retriever = {
  async retrieve() {
    return { items: [], diagnostics: [] }
  },
}
await new ResearchLoop(planner, retriever).run(
  { text: 'alpha' },
  { signal: new AbortController().signal, now: new Date(), requestId: 'bad-plan', config: {} },
)
```

实际结果：

```text
THREW TypeError: Cannot read properties of undefined (reading 'length')
```

根因：

- `src/research/loop.ts:284-297` 只验证 `plan` 非空且 `plan.queries` 是数组；
- `src/research/loop.ts:182-190` 的 `queryForRound()` 直接读取 `plan.kinds.length`；
- 当 planner 返回 `{ queries: ['alpha'] }` 时，`kinds` 为 `undefined`，在构造检索查询时抛出。

契约冲突：

- `docs/research/research-loop.md:16` 声明所有停止路径都返回已累积证据，planner 失败不应丢失 partial result；
- `docs/research/research-loop.md:144-156` 定义 `planner_exhausted` / `error` 停止原因；
- `docs/research/research-loop.md:158-174` 定义 `research_invalid_plan` diagnostic。

预期行为：返回 `planner_exhausted` 或 `error`，并带 `research_invalid_plan`，不得让 `run()` reject。

修复后复验：

```text
stopReason=error
diagnostics=[research_invalid_plan]
```

不再抛出 TypeError；新增缺 `kinds` 与“有效轮后缺 `kinds`”回归测试均通过。

### 3.2 畸形 retriever 返回会直接抛出

Probe：

```js
const planner = {
  async plan() {
    return {
      queries: ['alpha'],
      kinds: ['web'],
      filters: {},
      strategy: 'deterministic',
      diagnostics: [],
    }
  },
}
const retriever = {
  async retrieve() {
    return { items: null, diagnostics: [] }
  },
}
await new ResearchLoop(planner, retriever).run(
  { text: 'alpha' },
  { signal: new AbortController().signal, now: new Date(), requestId: 'bad-retriever', config: {} },
)
```

实际结果：

```text
THREW TypeError: Cannot read properties of null (reading 'length')
```

根因：

- `src/research/loop.ts:322-347` 对 fulfilled result 直接访问 `result.value.items.length` 与 `result.value.diagnostics`；
- 没有运行时验证 retriever 返回结构；
- 单个 retriever 的畸形结果会拖垮整个 research loop。

契约冲突：

- `docs/research/research-loop.md:158-174` 定义 `research_retriever_failed`；
- 模块职责要求单 retriever 失败不拖垮整体循环。

预期行为：记录 `research_retriever_failed`，继续其他查询 / 轮次，最终返回 partial result。

修复后复验：

```text
stopReason=no_new_evidence
diagnostics=[research_retriever_failed, research_no_new_evidence]
```

不再抛出 TypeError；新增 `items:null` 与“同轮有效 sibling query 不被丢弃”回归测试均通过。

## 4. 全量测试附带问题

修复后 `npm test` 结果：

```text
tests 202
pass 201
fail 1
```

唯一失败不在 research 模块：

1. `tests/crawler.test.mjs:300` per-host rate-limit timing probe；
   - 全量并发运行时失败；
   - 单独复跑 `tests/crawler.test.mjs` 时 **12/12 PASS**，疑似时序波动。

原 MCP stdio smoke 失败已在并行线修复后消失。本验收未修改 crawler 或其他模块源码。

## 5. 已完成的修复与回归

1. `ResearchLoop` 在消费 plan 前验证完整运行时 schema：
   - `queries: string[]`；
   - `kinds: SearchKind[]`；
   - `filters: object`；
   - `diagnostics: ProviderDiagnostic[]`。
2. 畸形 plan 转为 `research_invalid_plan` diagnostic，并返回 `planner_exhausted` 或 `error`。
3. 消费 retriever 结果前验证 `items` 与 `diagnostics` 都是数组；畸形结果按 `research_retriever_failed` 隔离。
4. 已增加回归测试：
   - `{ queries: ['alpha'] }` 缺 `kinds`；
   - 有效轮后缺 `kinds` 仍保留 partial evidence；
   - `{ items: null, diagnostics: [] }`；
   - 同轮有效 sibling query 不被畸形结果丢弃。
5. 修复后复跑 research **13/13**、research + retrieval + v0.2 integration **23/23**、build/typecheck 与全量测试。

## 6. 最终判定

**PASS**。

原 FAIL 的两个运行时 schema 边界已修复并独立复验：

- 缺 `kinds` 的 plan 返回 `research_invalid_plan`，不再抛 TypeError；
- `items:null` 的 retriever 返回 `research_retriever_failed`，不再拖垮整个循环；
- research 单测 **13/13**、research + retrieval + v0.2 integration **23/23**、build/typecheck 均通过；
- 全量测试 **201/202**，唯一失败为 crawler 限速时序 probe，单独复跑 **12/12** 通过，与 research loop 无关。

因此 research loop 满足本次独立验收要求。
