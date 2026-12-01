# Query Planner / Hybrid Retrieval / Rerank 实现与消融

- 模块：v0.2 `src/planner/`、`src/retrieval/`
- 日期：2026-12-01
- 范围：确定性查询规划、可选本地 OpenAI 兼容 LLM 规划、BM25、cosine、RRF、可选本地 HTTP cross-encoder rerank
- 约束：零运行时依赖；只使用 Node 标准库；所有测试均为本地 mock

## 1. Prior-art 与许可决策

详细源码调研见 [benchmark-retrieval.md](<../../../../research/search-quality/benchmark-2026-11-30/benchmark-retrieval.md>)。

| 来源 | 许可 | 借鉴内容 | 本模块决策 |
|---|---|---|---|
| Qdrant `reciprocal_rank_fusion.rs` / `score_fusion.rs` | Apache-2.0 | RRF、DBSF、分数归一化 | **adapt 公式**；按 TypeScript 契约重写，不复制 Rust 代码 |
| bm25s `scoring.py` | MIT | Robertson / Lucene / ATIRE BM25 公式 | **reimplement**；核心要求零运行时依赖，直接用 TypeScript 实现 Lucene 变体 |
| LlamaIndex `fusion_retriever.py` | MIT | 多查询生成、RRF、relative-score、DBSF | **adapt 设计**；实现确定性多查询与可选 LLM 多查询 |
| rerankers `TransformerRanker` | Apache-2.0 | cross-encoder batch 推理接口 | **adapt 接口**；本模块只实现 HTTP rerank 适配，不引入 torch/transformers |
| RankLLM `listwise_rankllm.py` | Apache-2.0 | listwise 滑动窗口与输出解析 | 本轮不实现；作为后续高成本重排支路 |
| Rankify | 无 LICENSE | HyDE / hybrid 接口设计 | **不复制、不依赖**；仅记录设计参考 |

本模块没有复制任何第三方源码；BM25、cosine、RRF 均是公式的 clean-room TypeScript 实现。

## 2. Query Planner

### 2.1 冻结契约

`QueryPlan` 定义在 `src/planner/types.ts`，与 `docs/02-v2架构与契约.md` 一致：

```ts
interface QueryPlan {
  queries: string[]
  kinds: SearchKind[]
  filters: SearchFilters
  strategy: 'deterministic' | 'llm'
  diagnostics: ProviderDiagnostic[]
}
```

### 2.2 确定性规划

`DeterministicQueryPlanner` 只做可预测、可复现的变换：

1. Unicode NFKC、控制字符清理、空白折叠、长度截断。
2. 提取 `site:example.com`，合并进 `filters.domains`，并从查询中移除。
3. 生成子查询：
   - 完整清洗查询；
   - 按换行、分号、问号拆分；
   - 去英文 / 中文常见问句前缀；
   - 提取引号短语。
4. 去重并限制数量，默认最多 4 条、每条最多 256 字符。
5. 显式 `kinds` 优先；否则按关键词推断 github/npm/arxiv/docs/security/news/knowledge/site，默认 web。
6. 输出 `planner_deterministic` diagnostic；空查询与截断分别报告。

### 2.3 可选本地 LLM 规划

`OpenAICompatibleQueryPlanner` 调用本地 OpenAI 兼容 `/chat/completions`：

- 请求使用 `response_format: { type: 'json_object' }`、`temperature: 0`。
- 提示词只要求返回 `queries / kinds / filters`，不允许工具调用或执行代码。
- 响应按 schema 校验：
  - `queries` 必须是字符串数组；
  - `kinds` 只接受冻结的 `SearchKind`；
  - `filters` 只接受白名单字段，数组元素必须为字符串；
  - 原始查询始终排在第一位；
  - 查询数、响应字节数、超时均有上限。
- 支持 `fetchImpl` 注入，测试不访问网络。

### 2.4 回退与诊断

LLM 不可用时回退确定性规划，`strategy` 保持 `deterministic`，并追加 diagnostic：

| 情况 | code | level | retryable |
|---|---|---|---|
| 超时 | `planner_llm_timeout` | warn | true |
| 网络不可用 | `planner_llm_unavailable` | warn | true |
| HTTP 5xx | `planner_llm_http_error` | warn | true |
| HTTP 4xx | `planner_llm_http_error` | error | false |
| 坏 JSON | `planner_llm_bad_json` | error | false |
| schema 不合法 | `planner_llm_invalid_plan` | error | false |
| 响应过大 | `planner_llm_response_too_large` | warn | true |

调用方主动 abort 不会被伪装成模型回退，而是继续抛出 abort reason。

超时是**硬 deadline**：`Promise.race` 同时竞争 LLM 操作、timeout 与 caller abort。即使 `fetchImpl` 不遵守 `AbortSignal`，`plan()` 也会在 `timeoutMs` 内返回确定性回退与 `planner_llm_timeout`。

## 3. Hybrid Retrieval

### 3.1 后端契约

`src/retrieval/types.ts` 定义三个可独立替换的接口：

```ts
interface LexicalBackend<T> {
  id: string
  search(query: string, limit: number, signal: AbortSignal): Promise<readonly ScoredDocument<T>[]>
}

interface SemanticBackend<T> {
  id: string
  search(query: string, limit: number, signal: AbortSignal): Promise<readonly ScoredDocument<T>[]>
}

interface Reranker<T> {
  id: string
  rerank(query: string, items: readonly ScoredDocument<T>[], signal: AbortSignal): Promise<readonly ScoredDocument<T>[]>
}
```

后续 SQLite FTS5 / 向量索引只需实现对应接口，不需要改融合层。

### 3.2 BM25 baseline

`InMemoryLexicalBackend` 实现 Lucene 风格 BM25：

```text
idf = log(1 + (N - df + 0.5) / (df + 0.5))
score = Σ idf * (tf * (k1 + 1)) / (tf + k1 * (1 - b + b * dl / avgdl))
```

默认 `k1=1.2`、`b=0.75`。分词器使用 Unicode 规则：Han 字符单字成 term，其他语言按连续字母数字成词。该实现用于 baseline 与测试，不替代生产 FTS5 的 phrase、字段加权、布尔查询能力。

### 3.3 Semantic baseline

`InMemorySemanticBackend` 实现 cosine：

```text
cosine(a, b) = dot(a, b) / (||a|| * ||b||)
```

零向量、维度不一致、非有限值会被跳过。生产 embedding 服务通过 `embedQuery` 注入。

### 3.4 归一化与 RRF

每路分数先做 min-max 归一化到 `[0,1]`，随后使用标准 weighted RRF：

```text
rrf(doc) = Σ weight_i / (k + rank_i(doc) + 1)
```

- 默认 `k=60`。
- 原始分数只用于单路内部排序，跨路融合只看排名。
- 同一文档按 `id` 去重，并记录 `sources`。
- 权重必须有限、非负、总和大于 0。
- 单源模式下，启用源的权重必须在构造时大于 0；`lexicalWeight=0` 或 `semanticWeight=0` 会 fail-fast，不会等到搜索阶段才报错。
- 并列时按文档 id 稳定排序。

### 3.5 Hybrid 流程

1. lexical 与 semantic 并行执行，各自带硬 deadline 与 AbortSignal。
2. backend 返回非数组、缺 `document`、缺非空 `id`、缺 `title/content` 或非有限分数时，整源按 `retrieval_lexical_failed` / `retrieval_semantic_failed` 隔离，不拖垮另一源。
3. 两路分别归一化后做 RRF。
4. 如启用 rerank，取融合前 `rerankCandidates` 个候选调用本地 reranker。
5. rerank 失败、超时或返回空结果时回退 RRF 结果，并产生 `retrieval_rerank_failed`。
6. `sourceTimeoutMs` 对 backend 与 reranker 都是硬 deadline；即使实现忽略 AbortSignal，也会按时返回诊断或回退。
7. 最终按 `limit` 截断，返回 stats 与 ablation 开关。

### 3.6 本地 cross-encoder HTTP 适配

`HttpCrossEncoderReranker` 实现常见的本地 `/rerank` 契约：

```json
{
  "model": "optional-model-name",
  "query": "query",
  "documents": ["passage one", "passage two"],
  "top_n": 2
}
```

响应支持：

```json
{ "results": [{ "index": 0, "relevance_score": 0.9 }] }
```

也兼容 `data` 或顶层数组，以及 `score` 字段。请求支持超时、响应字节上限、自定义 headers 与 `fetchImpl` 注入。

## 4. 消融开关

`HybridRetriever` 的每一层都可以独立关闭：

| 配置 | lexical | semantic | rerank | 用途 |
|---|---|---|---|---|
| 仅 lexical | on | off | off | BM25 baseline |
| 仅 semantic | off | on | off | dense baseline |
| hybrid | on | on | off | RRF 融合 baseline |
| hybrid + rerank | on | on | on | 完整增强 |
| 单源失败注入 | on/off | on/off | off | 故障隔离 |

Planner 侧对应：

| 配置 | strategy | 用途 |
|---|---|---|
| `DeterministicQueryPlanner` | deterministic | 零成本、可复现 baseline |
| `OpenAICompatibleQueryPlanner` 成功 | llm | 多查询扩展增强 |
| LLM 超时/坏 JSON | deterministic | 回退消融 |

## 5. 本地测试证据

命令：

```bash
npx tsc --target ES2023 --module NodeNext --moduleResolution NodeNext --lib ES2023,DOM \
  --rootDir . --outDir dist --declaration --strict --noUncheckedIndexedAccess \
  --exactOptionalPropertyTypes --esModuleInterop --skipLibCheck \
  src/planner/index.ts src/retrieval/index.ts
node --test tests/planner.test.mjs tests/retrieval.test.mjs
```

结果：**20/20 通过**。全量 `npm run build`、`npm run typecheck`、`npm test` 均通过；全量测试 **208/208**。

覆盖：

- 确定性查询清洗、子查询、site 提取、kind 推断、空查询；
- LLM 正常 JSON、超时、坏 JSON、schema 错误、调用方 abort；
- LLM `fetchImpl` 忽略 AbortSignal 时的硬 deadline 回退；
- BM25 排序、cosine 排序、min-max 归一化、RRF 去重融合；
- hybrid 正常路径；
- rerank 开 / 关；
- lexical / semantic 独立消融；
- malformed hit（缺 `document` / `id`）按源失败隔离；
- 单源零权重构造期 fail-fast；
- backend / reranker 忽略 AbortSignal 时的硬 deadline；
- 单源失败隔离、rerank 失败回退；
- 本地 HTTP rerank 请求与响应解析；
- `hybridRetrieverToResearch` 的 `ScoredDocument<T> -> SearchEvidence` 边界映射。

## 6. 集成 notes

- `src/index.ts` 不在本任务写域内，因此未修改根导出；集成方直接 import：
  - `dist/src/planner/index.js`
  - `dist/src/retrieval/index.js`
- task-15 的 SQLite FTS5 / vector 后端应实现 `LexicalBackend` / `SemanticBackend`。
- task-18 research loop 可对每个 `QueryPlan.queries` 调用 `HybridRetriever.search`，再按 evidence 契约合并。
- `hybridRetrieverToResearch(retriever, toEvidence)` 负责把 `ScoredDocument<T>` 映射为 `SearchEvidence`；research core 不需要知道每种 `T` 的结构。
- `retrieverFromSearch` 继续只适配 `SearchOrchestrator` 式 `SearchQuery/SearchResponse`，不直接承载 `HybridRetriever`。
- 所有网络适配器必须继续支持 `AbortSignal`、超时与响应体上限。

## 7. 已知限制

1. In-memory BM25 是 baseline，不是生产 FTS5；中文分词与 phrase 需要后续索引层补足。
2. LLM planner 的增益必须用真实 qrels 做配对判决；本地 mock 只能证明契约与回退正确。
3. HTTP rerank 假设服务端实现 `/rerank` 契约；其他协议需要新 adapter。
4. 本轮没有测真实模型延迟与质量；`docs/02-v2架构与契约.md` 要求的 base vs enhanced 消融需在 qrels 就绪后执行。
5. RRF 的 `k` 与权重对结果敏感，实验配置必须显式记录，不能只写“RRF”。
