# RESEARCH

## 已完成的横向调研

- SearXNG：AGPL-3.0，元搜索编排器，只作可选适配器。
- Vane/Perplexica：MIT，本地编排 + SearXNG/本地 LLM，不是独立索引。
- Exa MCP：MIT 客户端，默认调用 `api.exa.ai`。
- Tavily MCP：MIT 客户端，默认调用 `api.tavily.com/*`。
- Mwmbl：AGPL-3.0，独立开放索引，活跃但规模小。
- Stract：AGPL-3.0，独立索引，仓库已归档。
- 官方 Fetch MCP：MIT，安全抓取参考。
- DuckDuckGo MCP：MIT，缓存/限流参考。

## 各 provider 调研

待八线 agent 写入 `docs/research/providers/<id>.md`。

## 第一轮独立验收与跨线审查

- `docs/research/providers/*-verify.md`：docs/site/knowledge PASS；github/npm/arxiv/security/news FAIL。
- `docs/research/cross-line-architecture-review.md`：F-01..F-16，critical SSRF 与 evidence integrity 优先。
- `docs/research/cross-line-license-review.md`：无 AGPL/GPL/Exa/Tavily/SearXNG 运行时依赖。

## 第二轮修复

- 任务书：`docs/prompts/remediation-v1.md`。
- 工作流：`workflow-aa248623adac4c7e`。
- 输出：`docs/research/providers/*-fix.md`、`*-reverify.md`、`core-remediation.md`、`final-acceptance.md`。

## v0.2 研究索引

- `docs/02-v2架构与契约.md`：七模块边界与冻结接口。
- `docs/research/ablation-matrix.md`：A0–A7 消融与判决规则。
- `eval/qrels/history-queries.json`：150 条真实历史查询与溯源。
- `docs/research/crawler.md`：待 agent-7。
- `docs/research/index.md`：待 agent-8。
- `docs/research/qrels.md`：待 bench-current-gap。
- `docs/research/planner-retrieval.md`：待 bench-retrieval。
- `docs/research/research-loop.md`：待 bench-ai-search。
- `docs/research/claim-citation.md`：待 bench-agent-search。
- `docs/research/interfaces.md`：待 search-stack-auditor。

## v0.2 最终研究索引

- `docs/research/crawler.md` / `crawler-index-independent.md`
- `docs/research/index.md`
- `docs/research/qrels.md` / `qrels-independent.md`
- `docs/research/planner-retrieval.md` / `planner-retrieval-independent.md`
- `docs/research/research-loop.md` / `research-independent.md`
- `docs/research/claim-citation.md` / `claim-citation-independent.md`
- `docs/research/interfaces.md` / `interfaces-independent.md`
- `docs/research/v2-integration.md`
- `docs/research/v2-final-acceptance.md`

## v0.3 研究索引

- `docs/research/star-strategy.md`：待 task-21。
- `docs/research/v0.3-gap.md`：待 task-22。
- `docs/research/closed-source-behavior.md`：待 task-23。
- `docs/research/v0.3-benchmark-plan.md`：待 task-24。
- `docs/research/answer-engine.md`：待 task-25。
- `docs/research/conversation-planner.md`：待 task-26。
- `docs/research/demo.md`：待 task-27。
- `docs/research/benchmark-v3.md`：task-28。
- `docs/research/mcp-research-fix.md`：task-29。
- `docs/research/crawler.md`：task-30（browser rendering）。
- `docs/research/semantic-cache.md`：task-31。
- `docs/research/observability.md`：task-33。
- `docs/research/v0.3-final-acceptance.md`：v0.3.0 最终验收。
