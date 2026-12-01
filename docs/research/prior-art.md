# Prior-art 与许可闸门

## 核心约束

只复制/依赖 MIT、Apache-2.0、BSD 代码；AGPL/GPL/自定义许可只读设计或独立进程。

## 候选

| 项目 | 许可 | 维护 | 可借鉴点 | 风险 | 结论 |
|---|---|---|---|---|---|
| SearXNG | AGPL-3.0 | 活跃 | 引擎编排、去重、超时、熔断 | copyleft、依赖上游 | 只作可选适配器 |
| Vane/Perplexica | MIT（SearXNG 另为 AGPL） | 活跃 | Agent 研究循环、本地 LLM | 捆绑 SearXNG | adapt 设计，不复制 AGPL |
| Exa MCP | MIT | 活跃 | 证据输出、tool schema | 服务托管 | 只作质量参照 |
| Tavily MCP | MIT | 活跃 | extract/crawl 工具语义 | 服务托管 | 只作质量参照 |
| official Fetch MCP | MIT | 活跃 | SSRF、DNS、流式限额 | Python 生态 | adapt 设计 |
| DuckDuckGo MCP | MIT | 活跃 | TTL/LRU、singleflight、限流 | DuckDuckGo 上游 | adapt 设计 |
| Mwmbl | AGPL-3.0 | 活跃 | 独立索引、爬虫 | copyleft、规模小 | 只读设计 |
| Stract | AGPL-3.0 | 已归档 | Rust 独立索引 | 停止维护 | 否决依赖 |
| bm25s | MIT | 活跃 | BM25 内核 | Python | 可选 depend |
| Tantivy | MIT | 活跃 | Rust 倒排索引 | Rust 工具链 | 可选 depend |

## 当前决策

- 核心 TypeScript + Node 标准库，零运行时依赖起步。
- 本地索引优先 Node 内置 SQLite FTS5；不满足时再评估 MIT 组件。
- 所有新增依赖必须在 provider 调研文档中给出许可与固定版本。
