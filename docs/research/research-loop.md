# Research Loop（v0.2）

## 职责

`src/research/` 实现与聊天 UI 无关的多轮研究循环：

```text
plan → retrieve → assess → refine
```

- `plan`：planner 根据原始查询、历史查询、已累积证据和上一轮评估生成下一轮查询。
- `retrieve`：retriever 执行本轮查询，返回 `SearchEvidence` 与 diagnostics。
- `assess`：默认评估器估计查询词覆盖度、缺失词、来源多样性和是否足够。
- `refine`：下一轮 planner 调用接收最新 assessment；没有新查询时停止。

所有停止路径都返回已经累积的证据，不会因为 deadline、预算或 planner 失败而丢失 partial result。

## 公开接口

```ts
const loop = new ResearchLoop(planner, retriever, {
  maxRounds: 4,
  deadlineMs: 30_000,
  maxChars: 24_000,
  maxItems: 200,
  maxQueriesPerRound: 3,
  targetCoverage: 0.8,
  maxStaleRounds: 1,
})

const result = await loop.run(query, context)
```

### Planner

```ts
interface ResearchPlanner {
  plan(input: {
    query: SearchQuery
    round: number
    previousQueries: readonly string[]
    evidence: readonly SearchEvidence[]
    assessment?: ResearchAssessment
    context: SearchContext
  }): Promise<ResearchPlan>
}
```

`ResearchPlan` 与 v0.2 冻结的 `QueryPlan` 结构兼容：

```ts
interface ResearchPlan {
  queries: readonly string[]
  kinds: readonly SearchKind[]
  filters: SearchFilters
  strategy: 'deterministic' | 'llm'
  diagnostics: readonly ProviderDiagnostic[]
}
```

### Retriever

```ts
interface ResearchRetriever {
  retrieve(query: SearchQuery, context: SearchContext): Promise<{
    items: readonly SearchEvidence[]
    diagnostics: readonly ProviderDiagnostic[]
  }>
}
```

`SearchResponse` 可直接作为该返回类型使用；适配 `SearchOrchestrator` 时可使用：

```ts
const retriever = retrieverFromSearch(orchestrator)
```

`retrieverFromSearch()` 只把方法名从 `search()` 映射为 `retrieve()`，不改变取消信号或结果结构。

`HybridRetriever` 的 `ScoredDocument<T>` 需要先映射成 `SearchEvidence`，应由 retrieval 边界提供 `hybridRetrieverToResearch(retriever, toEvidence)`；research core 不假设通用文档类型 `T` 的结构。

### 运行时结构校验

planner 与 retriever 都是外部扩展点，因此返回值在进入核心逻辑前会做运行时校验：

- planner 必须返回 `queries/kinds/filters/strategy/diagnostics` 完整结构；缺 `kinds`、filters 非对象、strategy 非法或 diagnostics 非法时，记录 `research_invalid_plan`，停止为 `error`，返回已有证据或空 partial result，不调用 retriever。
- retriever 必须返回 `{ items: Array, diagnostics: Array }`；`items: null`、缺字段或 diagnostics 非法时，记录 `research_retriever_failed`，隔离该查询结果，不抛异常。
- 单条 evidence 缺少必要字段、kind 非法、score 非有限数或 citation 结构导致校验抛错时，跳过该条并记录 diagnostic；同轮其它合法查询结果照常保留。

### Result

```ts
interface ResearchResult {
  query: SearchQuery
  items: readonly SearchEvidence[]
  diagnostics: readonly ProviderDiagnostic[]
  rounds: readonly ResearchRound[]
  coverage: number
  missingTerms: readonly string[]
  stopReason: ResearchStopReason
  partial: boolean
  truncated: boolean
  stats: ResearchStats
}
```

- `partial`：未达到 coverage target，也不是干净的 planner exhaustion。
- `truncated`：证据被 char/item budget 截断。
- `rounds[]`：每轮查询、检索条数、新增证据、覆盖度和耗时。

## 证据累积与去重

每轮检索结果先经过 `validateEvidence()`，然后与历史证据一起交给 `dedupeEvidence()`：

- 相同 canonical URL + kind 合并为一条；
- 内容与 citation 从同一 winner 原子保留，不跨来源拼接；
- provider 元数据合并；
- 新增证据数按 `evidenceKey()` 前后集合差计算；
- 完全相同或大小写不同的历史查询不会重复执行。

最终证据使用 `rankEvidence()` 做 provider RRF，再依次应用 item budget 和 char budget。

## 覆盖度估计

默认 `HeuristicResearchAssessor` 使用可解释的词项覆盖：

- 拉丁字母/数字/版本号/错误码按稳定 token 保留；
- 常见疑问词和填充词不计入分母；
- 短 CJK 连续段作为一个语义项，超长 CJK 段取首尾四字窗口，避免 bigram 膨胀分母；
- 证据标题、snippet、content、URL 和字符串 metadata 都参与匹配；
- `coverage = coveredTerms / totalTerms`；
- 没有任何查询词时，有证据视为 1，无证据视为 0；
- `sufficient = evidence.length > 0 && coverage >= targetCoverage`。

覆盖度是停止启发式，不是语义正确性证明。需要更高精度时可注入自定义 `ResearchAssessor`。

## 预算

| 选项 | 默认 | 作用 |
|---|---:|---|
| `maxRounds` | 4 | 最大研究轮数 |
| `deadlineMs` | 30,000 | 整个研究循环的硬墙钟预算 |
| `maxChars` | 24,000 | 最终证据字符预算 |
| `maxItems` | 200 | 最终证据条数预算 |
| `maxQueriesPerRound` | 3 | 每轮最多执行的新查询数 |
| `targetCoverage` | 0.8 | 提前停止的覆盖度目标 |
| `maxStaleRounds` | 1 | 连续无新证据轮数阈值 |
| `maxDiagnostics` | 100 | 返回 diagnostics 上限 |

deadline 通过 `AbortSignal` 同时约束 planner 和 retriever。剩余时间会写入每轮 `SearchContext.deadlineMs`。

## 停止条件

| `stopReason` | 含义 |
|---|---|
| `coverage_target` | 覆盖度达到目标，正常提前停止 |
| `planner_exhausted` | planner 没有返回新的非空查询 |
| `max_rounds` | 达到最大轮数 |
| `deadline` | 总 deadline 到达 |
| `aborted` | 调用方取消 |
| `no_new_evidence` | 连续 `maxStaleRounds` 轮没有新证据，或首轮零证据 |
| `char_budget` | 累积证据超过字符预算 |
| `item_budget` | 累积证据超过条数预算 |
| `error` | planner 结构非法、planner 失败等核心步骤错误 |

## Diagnostics

主要代码：

- `research_planner_failed`
- `research_invalid_plan`
- `research_retriever_failed`
- `research_invalid_evidence`
- `research_assessor_failed`
- `research_deadline_exceeded`
- `research_aborted`
- `research_no_new_evidence`
- `research_max_rounds`
- `research_planner_exhausted`
- `research_char_budget_exceeded`
- `research_item_budget_exceeded`
- `research_diagnostics_budget_exceeded`

## 测试

`tests/research.test.mjs` 使用 mock planner/retriever 覆盖：

1. 正常多轮：部分覆盖 → refine → 覆盖目标；
2. 提前停止：首轮即达到目标；
3. 超时：后续轮挂起，返回首轮 partial evidence；
4. 无新证据：重复 URL 被去重后停止；
5. 字符预算：截断并返回 diagnostic；
6. 最大轮数：保留全部累积证据后停止；
7. 覆盖度词项提取；
8. 选项校验；
9. planner 缺 `kinds`：`invalid_plan` + empty partial result，且不调用 retriever；
10. planner 第二轮缺 `kinds`：保留首轮证据并返回 partial result；
11. retriever `items: null`：`research_retriever_failed` 隔离，不抛异常；
12. 同一轮一个查询结构非法、另一个查询合法：保留合法结果；
13. 单条畸形 evidence：跳过并记录 diagnostic，不抛异常。

## 已知边界

- 默认覆盖度是词项启发式，不理解同义词、否定或推理关系。
- planner 与 retriever 的并发度由 planner 的 `maxQueriesPerRound` 控制；本模块不额外引入线程池。
- 本模块不负责 claim citation support；claim 级判断属于 `src/citation/`。
- 本模块不直接依赖 planner/retrieval 的具体实现，便于并行开发和消融实验。
