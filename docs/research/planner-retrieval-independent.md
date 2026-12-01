# Planner / Retrieval 独立复验

- 日期：2026-12-01
- 验收人：`search-stack-auditor`
- 范围：`src/planner/**`、`src/retrieval/**`、对应测试与 `docs/research/planner-retrieval.md`
- 约束：不改源码；只运行 build/typecheck/定向与全量测试、本机 mock probe；唯一写入为本报告

## 结论

**PASS。**

此前独立验收发现的 3 项边界缺陷均已修复并由本轮独立 probe 复现通过：

1. malformed backend hit 现在被隔离为来源失败，不再拖垮 sibling source；
2. 单源零权重在构造时 fail-fast；
3. backend / reranker / LLM fetch 忽略 AbortSignal 时，硬 deadline 仍能生效。

## 1. 编译与测试

~~~text
npm run build
PASS

npm run typecheck
PASS

node --test tests/planner.test.mjs tests/retrieval.test.mjs
20/20 PASS

npm test
208/208 PASS
~~~

## 2. 此前失败项复验

### 原 F-01 · malformed backend hit

复现：lexical 返回 `[{ score: 1 }]`，semantic 返回有效 `b` 文档。

~~~text
items: ["b"]
diagnostics: ["retrieval_lexical_failed"]
~~~

判定：**PASS**。`validHits` 现在校验 `document.id/title/content`，异常被 `#runSource` 捕获并隔离。

### 原 F-02 · 单源零权重

复现：`new HybridRetriever({ lexical, lexicalWeight: 0 })`。

~~~text
Error: lexicalWeight must be greater than zero when lexical retrieval is enabled
~~~

判定：**PASS**。错误在构造阶段出现，不再延迟到 search。

### 原 F-03 · 忽略 AbortSignal 的硬 deadline

| Probe | 配置 | 实测 | 判定 |
|---|---|---|---|
| backend 挂起 | `sourceTimeoutMs: 20` | 66ms 返回，sibling `b` 保留，`retrieval_lexical_timeout` | PASS |
| reranker 挂起 | `sourceTimeoutMs: 20` | 43ms 返回，RRF 结果 `a` 保留，`reranked=false`，`retrieval_rerank_failed` | PASS |
| LLM fetch 挂起 | `timeoutMs: 20` | 43ms 返回，`strategy=deterministic`，`planner_llm_timeout`，`retryable=true` | PASS |

判定：**PASS**。`raceWithHardDeadline` 与 planner 的 `Promise.race` 不再依赖下游主动遵守 signal。

## 3. 主路径回归

- Deterministic planner 清洗、子查询、site 提取、kind 推断：PASS
- LLM 正常 JSON、坏 JSON、schema 错误、caller abort：PASS
- BM25 与 cosine baseline：PASS
- lexical-only / semantic-only / hybrid / hybrid+rerank 消融：PASS
- RRF 公式、来源并集、重复抑制：PASS
- 单源失败隔离与 rerank failure fallback：PASS
- HTTP rerank `results` / `data` / 顶层数组与错误语义：PASS
- `hybridRetrieverToResearch` mapper、diagnostics 与 signal 传递：PASS

## 4. 最终判定

- 功能主路径：**PASS**
- 异常边界与硬 deadline：**PASS**
- 编译、定向测试与全量测试：**PASS**
- 综合：**PASS**
