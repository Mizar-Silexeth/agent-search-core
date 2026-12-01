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
