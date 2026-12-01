# v0.2 全链路集成验收

- 日期：2026-12-01
- 测试：`tests/v2-integration.test.mjs`
- 范围：本地 mock 页面 → Crawler → SQLite Index → Hybrid Retrieval → Research Loop → Claim Assessment
- 源码改动：无；只新增测试与本文档

## 1. 验收链路

```text
crawlUrl(local mock HTML)
  → SqliteIndex.upsertDocument(FTS5 + Float32 vector)
  → SqliteLexicalBackend + SqliteSemanticBackend
  → HybridRetriever(RRF)
  → hybridRetrieverToResearch
  → ResearchLoop + DeterministicQueryPlanner
  → assessClaim(heuristic)
```

本地 mock 站点提供两个页面：

1. `/guide`
   - 标题：`Local Search Guide`
   - 正文：`SQLite FTS5 supports lexical search. Hybrid retrieval combines lexical and semantic evidence for local search.`
   - 向量：`[1, 0]`
2. `/semantic`
   - 标题：`Embedding Notes`
   - 正文：`Dense embeddings improve recall for local applications and complement keyword matching.`
   - 向量：`[0.6, 0.8]`

查询：`SQLite FTS5 hybrid retrieval`，查询向量：`[1, 0]`。

## 2. 验证点

### 2.1 Crawler → Index

- `crawlUrl` 使用 `allowInsecureLocalhost: true`、`respectRobots: false`、`followLinks: false`，只访问本地 mock。
- 两个页面均成功抽取为 `CrawlDocument`。
- crawler diagnostic 为空。
- 每个页面只写入一个显式 chunk，避免文档级 citation 与 chunk 内容错位。
- 每个文档写入一个 Float32 vector。
- 断言 `index.stats().documents === 2`、`vectors === 2`。

### 2.2 Lexical + Semantic → RRF

- `/guide` 同时命中 FTS5 lexical 与 cosine semantic。
- `/semantic` 只命中 semantic，用于验证双路融合不是单路重复。
- `/guide` 最终证据的 `metadata.sources` 必须同时包含：
  - `lexical-sqlite`
  - `semantic-sqlite`

### 2.3 Research Loop + Deterministic Planner

- `DeterministicQueryPlanner` 通过薄适配器接入 `ResearchPlanner`。
- 首轮检索后覆盖度达到 `1.0`。
- 断言：
  - `stopReason === 'coverage_target'`
  - `partial === false`
  - `rounds.length === 1`
  - `items.length === 2`
  - diagnostics 含 `planner_deterministic`

### 2.4 证据与引用

- 每条 `SearchEvidence` 保留 `content`、`url`、`title`、`score` 与来源 metadata。
- crawler 生成的 citation 必须满足：
  - `content.slice(start, end) === quote`
- `assessClaim` 对 claim `SQLite FTS5 supports hybrid retrieval` 返回：
  - `label === 'support'`
  - `method === 'heuristic'`
  - `confidence >= 0.55`
  - `evidenceIds` 包含 `/guide` 证据
- claim 返回的每个 citation 都重新绑定到原始 evidence content，并再次验证 offset 与 quote 完全一致。

### 2.5 预算

在同一真实链路上额外运行两组预算消融：

1. **char budget**
   - `maxChars = 正常结果总字符数 - 1`
   - 断言 `truncated === true`
   - 断言 diagnostics 含 `research_char_budget_exceeded`
   - 断言返回证据总字符数不超过预算。
2. **item budget**
   - `maxItems = 1`
   - 断言 `truncated === true`
   - 断言只返回 1 条证据
   - 断言 diagnostics 含 `research_item_budget_exceeded`

### 2.6 Diagnostics

集成测试验证三类诊断：

- planner 正常诊断：`planner_deterministic`
- 字符预算诊断：`research_char_budget_exceeded`
- 条数预算诊断：`research_item_budget_exceeded`

crawler 正常路径不产生错误诊断；research 正常路径不产生 budget 诊断。

## 3. 执行结果

```bash
npm run build
node --test tests/v2-integration.test.mjs
npm run typecheck
node --test tests/research.test.mjs tests/retrieval.test.mjs tests/v2-integration.test.mjs
```

结果：

| 命令 | 结果 |
|---|---|
| `npm run build` | **PASS，exit 0** |
| `node --test tests/v2-integration.test.mjs` | **1/1 PASS** |
| `npm run typecheck` | **PASS，exit 0** |
| research + retrieval + v0.2 integration | **23/23 PASS** |

补充：全量 `npm test` 为 **201/202**；唯一失败是 `tests/crawler.test.mjs` 的 per-host 时序 probe，单独复跑 crawler 测试 **12/12 PASS**，与本次集成链路无关。

## 4. Research schema 边界附带复验

按 lead 要求，同时复验了此前独立验收发现的两个边界：

1. planner 返回 `{ queries: ['alpha'] }` 缺 `kinds`
   - 现在返回 `stopReason=error`
   - diagnostics 含 `research_invalid_plan`
   - 不再抛 TypeError。
2. retriever 返回 `{ items: null, diagnostics: [] }`
   - 现在返回 `stopReason=no_new_evidence`
   - diagnostics 含 `research_retriever_failed`
   - 不再抛 TypeError。

详细结论已更新到 [research-independent.md](<research-independent.md>)，research loop 独立验收结论改为 **PASS**。

## 5. 结论

**PASS**。

v0.2 的 crawl → index → lexical/semantic hybrid → RRF → research adapter → research loop → claim assessment 全链路在本地 mock 环境下工作正常；证据、引用、预算与诊断均按契约传递。未修改任何源码。
