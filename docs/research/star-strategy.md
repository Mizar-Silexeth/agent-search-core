# v0.3 Star 策略：高 star Agent 搜索 / 回答 / RAG / MCP 项目调研

- 调研时间：2026-12-01
- 样本：23 个高 star 项目，覆盖 RAG/Agent 框架、向量检索基础设施、回答/研究 Agent、MCP 协议与生态。
- 方法：只读采集 GitHub 仓库页、raw README、releases/tags Atom；star 数为 2026-12-01 页面快照，发布节奏按最近 90 天 feed/tag 条目统计，feed 最多 10 条，因此 `10+` 表示至少 10 次而非精确总数。
- 目标：不是复制头部项目的功能，而是提炼 README 首屏、demo、安装、docs、release、integration、community 的可执行打法。

## 1. 样本总表

| 项目 | Stars | 类型 | 首屏定位 / 第一印象 | Demo | 安装体验 | Docs | 最近发布节奏 | Integration / Community |
|---|---:|---|---|---|---|---|---|---|
| [LangChain](https://github.com/langchain-ai/langchain) | 150,239 | Agent 框架 | “The agent engineering platform”；先给平台叙事，再给 Python/JS 入口 | README 以 quickstart 代码为主 | `pip install` / `npm install` | docs.langchain.com 首屏直达 | tags 10+/90d；latest core 1.8.5（2026-11-25） | OpenAI/Anthropic、LangGraph、LangSmith；X |
| [LlamaIndex](https://github.com/run-llama/llama_index) | 53,094 | RAG/文档框架 | 已从“RAG framework”转向“document parsing & extraction platform”，明确 LlamaParse 商业焦点 | 文档/benchmark 链接，无强 README 视频 | `pip install llama-index-core` | developers.llamaindex.ai | 2 releases/90d；v0.14.26（2026-11-13） | 300+ integrations；Discord/X |
| [Haystack](https://github.com/deepset-ai/haystack) | 27,146 | 生产级 Agent/RAG 框架 | “production-ready, context-engineered”强调可控流水线 | quickstart + pipelines | `pip install haystack-ai` | docs.haystack.deepset.ai | 10+/90d；v3.5.0（2026-11-10） | OpenAI/Anthropic/MCP；Discord/X/GitHub |
| [Dify](https://github.com/langgenius/dify) | 162,226 | Agent/RAG 工作台 | “Agentic workflows + RAG pipelines + collaborative workspace”，cloud/self-host 双入口 | 产品封面 + cloud 入口 | `docker compose up -d` | docs.dify.ai | tags 4/90d；v1.20.0（2026-11-18） | MCP/OpenAI；Discord/Reddit/X/LinkedIn |
| [RAGFlow](https://github.com/infiniflow/ragflow) | 95,005 | Agent-native 上下文引擎 | “context layer / agent-native database”，强调高保真上下文 | README 内 chunking/agentic GIF | Docker / Cloud | ragflow.io/docs | 10+/90d nightly；stable 1.0.0（2026-11-06） | Discord/X/Trendshift |
| [AnythingLLM](https://github.com/Mintplex-Labs/anything-llm) | 68,820 | 本地优先 AI 应用 | “all-in-one AI app”“chat with docs / agents / multi-user / no frustrating setup” | YouTube demo | Desktop / Docker | docs.anythingllm.com | 5/90d；v1.20.0（2026-11-18） | MCP/OpenAI/Anthropic；Reddit/GitHub |
| [Open WebUI](https://github.com/open-webui/open-webui) | 159,962 | 自托管 AI 界面 | “a home for AI”，offline/self-hosted，模型与 agent 入口清晰 | README demo GIF | `uvx open-webui@latest serve` / Docker | docs.openwebui.com | 10+/90d；v0.13.5（2026-11-25） | Ollama/OpenAI-compatible/ACP；Discord/X |
| [GraphRAG](https://github.com/microsoft/graphrag) | 36,798 | 研究型 Graph RAG | 明确标注 research project / maintenance mode，降低预期 | 论文 + blog + docs | Python quickstart | microsoft.github.io/graphrag | 2/90d；v3.3.0（2026-10-08） | GitHub Discussions；维护模式 |
| [Agno](https://github.com/agno-agi/agno) | 43,356 | 自管理 Agent 平台 | “self-managing agent platform”，build/run/automate 三段式 | coding-agent setup prompt 作为交互式 demo | Cloud templates / Docker / SDK | docs.agno.com | 10+/90d；v3.2.1（2026-11-17） | REST/MCP/Slack；AgentOS UI |
| [Pydantic AI](https://github.com/pydantic/pydantic-ai) | 21,482 | Python Agent SDK | “How Python does AI”，typed end-to-end，every model | 首屏代码即 demo | `pip install` / `uv add` | pydantic.dev/docs/ai | 10+/90d；feed latest 2026-12-01 | every model / web / terminal / voice / queue |
| [Milvus](https://github.com/milvus-io/milvus) | 46,777 | 向量数据库 | “high-performance vector database built for scale”，性能/规模优先 | milvus.io/milvus-demos | `pip install pymilvus` / Docker | milvus.io/docs | tags 10+/90d；milvus-3.0.7（2026-12-01） | LangChain/LlamaIndex/OpenAI；Slack/Discord/X |
| [Qdrant](https://github.com/qdrant/qdrant) | 35,815 | 向量搜索引擎 | “Vector Search Engine for next-gen AI”，Rust/性能/过滤 | 在线 semantic-search demo | `docker run -p 6333:6333 qdrant/qdrant` | qdrant.tech/documentation | 7/90d；v1.20.3（2026-12-01） | API/clients；Discord |
| [Weaviate](https://github.com/weaviate/weaviate) | 16,975 | 向量数据库 | “vector + keyword + RAG + reranking in one query interface” | HealthSearch demo | Docker Compose / `pip install weaviate-client` | docs.weaviate.io | 10+/90d；v1.40.8（2026-11-30） | LangChain/LlamaIndex/OpenAI；Agent skills |
| [Chroma](https://github.com/chroma-core/chroma) | 29,813 | AI 数据基础设施 | “open-source data infrastructure for AI”，安装块紧贴首屏 | 以代码 quickstart 为主 | `pip install chromadb` / `npm install chromadb` | docs.trychroma.com | 1/90d；latest 2026-10-22 | API；Discord |
| [pgvector](https://github.com/pgvector/pgvector) | 23,891 | Postgres 向量扩展 | “vector similarity search for Postgres”，与现有数据同一套 ACID/JOIN | SQL 三行示例即 demo | `make` / Docker / Homebrew / APT | README 内含完整安装与 SQL 文档 | 1/90d；v0.8.7（2026-10-01） | Postgres 生态；无 README 社区入口 |
| [GPT Researcher](https://github.com/assafelovic/gpt-researcher) | 31,018 | 自动研究 Agent | “autonomous agent that produces detailed, cited research reports” | 两段 Loom demo | `pip install gpt-researcher` / Docker / `npx skills` | docs.gptr.dev | 2/90d；2026-11-09 | LangChain/MCP/OpenAI/Anthropic；Discord/X |
| [DeerFlow](https://github.com/bytedance/deer-flow) | 86,038 | 长任务 SuperAgent harness | “researches, codes, creates”，sub-agents/memory/sandboxes/skills | 官网真实 case study + README 视频 | `git clone` + 网站引导 | 官网/文档入口 | 4/90d；v2.2.0（2026-11-04） | MCP/Cursor/Windsurf/OpenAI；GitHub Trending 社交证明 |
| [Graphiti](https://github.com/getzep/graphiti) | 33,223 | Agent 时序知识图谱 | “Build real-time knowledge graphs for AI agents”，memory/context 定位 | 代码与架构说明 | `pip install graphiti-core` / Docker | 文档入口较弱 | 10+/90d；v0.32.1（2026-11-24） | MCP/LangChain/OpenAI/Anthropic |
| [MCP reference servers](https://github.com/modelcontextprotocol/servers) | 92,418 | MCP 官方参考实现 | “reference implementations + community registry”，权威性优先 | 每个 server 的 npx/uvx 即 demo | `npx -y @modelcontextprotocol/server-memory` / `uvx` | modelcontextprotocol.io | 8/90d；v2.6.0（2026-11-27） | 官方多语言 SDK；GitHub Discussions |
| [MCP TypeScript SDK](https://github.com/modelcontextprotocol/typescript-sdk) | 13,853 | MCP 官方 SDK | “official TypeScript SDK”，v2 stable/migration 说明置顶 | 最小 server/client 代码 | `npm install @modelcontextprotocol/server` | ts.sdk.modelcontextprotocol.io | 10+/90d；1.32.2（2026-10-23） | MCP 协议；无额外社区入口 |
| [MCP Python SDK](https://github.com/modelcontextprotocol/python-sdk) | 25,026 | MCP 官方 SDK | “Python implementation of MCP”，docs 置顶 | 最小 server/client 代码 | `uv add "mcp[cli]"` | py.sdk.modelcontextprotocol.io | 3/90d；v2.3.0（2026-10-02） | MCP 协议；无额外社区入口 |
| [Awesome MCP Servers](https://github.com/punkpeye/awesome-mcp-servers) | 98,696 | MCP 生态目录 | “curated list of MCP servers”，目录即产品 | Glama 目录/评分 | 无安装，跳转各 server | README 本身 | 无 release；2026-11-30 仍日更 | Glama/Discord；赞助位明显 |
| [FastMCP](https://github.com/jlowin/fastmcp) | 28,835 | MCP 应用框架 | “fast, Pythonic way to build MCP servers and clients” | 首屏 Python 装饰器代码 | `pip install fastmcp`（README 正文） | gofastmcp.com | 10+/90d；v4.2.7a2（2026-11-29） | MCP server/client/apps；Discord |

> 注：`langchain-ai/open-deep-research` 当前仓库/raw 路径返回 404，已从样本剔除；不影响 23 个有效样本。GraphRAG 明确维护模式、Chroma/pgvector 发布较慢，说明高 star 并不等于高 cadence，类别头部地位和历史积累更重要。

## 2. 七条共同打法

### 2.1 README 首屏必须在 10 秒内回答“这是什么、给谁、怎么跑”

头部项目基本采用以下顺序：

1. 一句话定位；
2. 三个核心收益；
3. 一个可复制命令或代码块；
4. Docs / Demo / Community 三个 CTA；
5. 之后才是 badge、架构图和完整功能表。

反例是 badge 墙、长篇背景、先讲公司历史。LlamaIndex 首屏直接说明“当前焦点是文档解析”，这种诚实定位比模糊的“AI framework”更有利于传播。

### 2.2 Demo 有三种有效形态

- **终端代码即 demo**：MCP SDK、Pydantic AI、Chroma、pgvector。复制即可运行，转化最短。
- **GIF/视频 10–30 秒**：Open WebUI、RAGFlow、AnythingLLM、GPT Researcher、DeerFlow。适合证明“结果长什么样”。
- **在线 demo / cloud 入口**：Dify、RAGFlow、Qdrant、Milvus。降低安装摩擦，但需要托管与隐私说明。

对 `agent-search-core`，首选“45–60 秒终端 cast + MCP 配置片段”，不需要先做重型 Web UI。

### 2.3 安装体验决定 star 能否转成用户

- MCP 项目普遍用 `npx` / `uvx`，一条命令启动。
- Python 项目用 `pip install` / `uv add`。
- 应用/基础设施用 `docker run` / `docker compose`。
- 框架项目会给 starter package，降低“装核心后再拼十个插件”的成本。

`agent-search-core` 当前 `npm run build` 后才能用 CLI，公开后应提供 `npx agent-search-core` 或单行安装脚本，否则 README 首屏会流失用户。

### 2.4 Docs 不是附属品，而是首屏 CTA

23 个项目几乎都有独立 docs 站点，并在 README 前 20 行给出入口。Docs 的首屏普遍是：

- Quickstart；
- 3 个 recipe；
- API reference；
- Deployment/security；
- Migration/FAQ。

`agent-search-core` 的 docs 很完整，但当前分散在架构、state、research 多层。公开版需要一个“开发者入口页”，只保留 Quickstart、MCP、DSH、Provider、Eval 五条主线。

### 2.5 Release cadence 是“仍在维护”的信号

- 10+/90d：LangChain、Haystack、RAGFlow、Open WebUI、Agno、Pydantic AI、Milvus、Weaviate、Graphiti、MCP TS SDK、FastMCP。
- 4–8/90d：Dify、AnythingLLM、Qdrant、DeerFlow、MCP servers。
- 1–3/90d：LlamaIndex、GraphRAG、Chroma、pgvector、GPT Researcher、MCP Python SDK。
- 无 release 但日更：Awesome MCP Servers。

建议 `agent-search-core` 采用“每周 patch、每月 minor、每季度 roadmap”的可见节奏；即使功能不多，也要发 release notes 说明诊断、评测和兼容性改进。

### 2.6 Integration 要覆盖用户的“现有工作台”

头部项目不会只讲 API：

- MCP host：Claude Desktop、Cursor、Windsurf；
- 框架：LangChain、LlamaIndex、Haystack；
- 模型：OpenAI-compatible、Anthropic、Ollama；
- 部署：Docker、npm、pip、云模板；
- 数据：Postgres、对象存储、向量库。

`agent-search-core` 已有 CLI、MCP、DSH adapter，这是优势。公开版应把“接入 Cursor / Claude Desktop / DSH”做成三个 5 分钟 recipe。

### 2.7 Community 渠道要少而稳定

常见组合：

- Discord：实时支持与贡献者沉淀；
- X：发布、demo、趋势传播；
- GitHub Discussions：长问题与设计讨论；
- Reddit：r/LocalLLaMA、r/MachineLearning、垂直子版；
- HN：发布日与深度技术文；
- 目录/榜单：MCP Registry、Glama、Smithery、awesome-mcp-servers、Trendshift。

不要同时经营八个渠道。建议主力：**GitHub Discussions + Discord + X**，发布日补充 **HN + Reddit**。

## 3. agent-search-core 的差异化定位

### 3.1 不与谁竞争

- 不与 LangChain/LlamaIndex 比“框架完整度”；
- 不与 Milvus/Qdrant/pgvector 比“向量规模”；
- 不与 Dify/Open WebUI 比“产品 UI”；
- 不与 hosted search API 比“接入速度”。

### 3.2 真正占位

**Local-first evidence search core for AI agents.**

中文表达：**给 Agent 用的本地优先、可核验证据搜索层。**

三个支点：

1. **Local-first**：查询与数据默认不离开本机；provider 可插拔；
2. **Evidence-backed**：verbatim citations、offset 校验、空证据不编造；
3. **Zero runtime dependencies**：Node 标准库实现，易嵌入 CLI/MCP/DSH。

一句话草案：

> A local-first, evidence-backed search core for AI agents—multi-provider retrieval, verbatim citations, and zero runtime dependencies.

面向用户的第二句：

> Give your agent web search without handing your queries and private data to a hosted search API.

面向开发者的第三句：

> Embed it in a CLI, MCP server, or DSH bundle; keep provider failures, budgets, and citation validity under your control.

### 3.3 定位边界

- “Zero runtime dependencies”指 npm 运行时依赖为 0，不是“不访问任何外部 API”。README 必须解释清楚。
- 不宣称 SOTA、不宣称替代 Google、不宣称比 LangChain 更强。
- 强调“可验证、可复跑、可嵌入”，而不是“又一个 RAG 框架”。

## 4. README 首屏草案（英文）

````markdown
# agent-search-core

**Local-first, evidence-backed search for AI agents.**

Multi-provider retrieval, verbatim citations, and zero runtime dependencies.
Embed it in a CLI, MCP server, or DSH bundle—without sending your queries to a hosted search API.

[![MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D24-green.svg)](package.json)
[![Tests](https://img.shields.io/badge/tests-213%2F213-brightgreen.svg)](tests/)
[![MCP](https://img.shields.io/badge/MCP-ready-purple.svg)](docs/research/interfaces.md)

## 30-second demo

```bash
npm install --ignore-scripts
npm run build
node dist/src/cli.js search "Beyond Goldfish Memory" --provider arxiv --limit 3
```

Every result includes a source URL and a verbatim citation you can validate.

## Use it where you already work

- **CLI** — scriptable local search and evaluation
- **MCP** — expose search/fetch/research/crawl to any MCP host
- **DSH** — drop-in local web search provider
- **Library** — typed TypeScript API with budgets, diagnostics, and provider fusion

## Why not just call a hosted search API?

- Your queries and private context stay local by default.
- Every content claim has a verifiable citation.
- Provider failures are isolated and diagnosed, not hidden as empty results.
- No runtime package dependencies; no hosted account required.

**[Quickstart](docs/01-架构与契约.md)** · **[MCP guide](docs/research/interfaces.md)** · **[Eval & qrels](docs/research/qrels.md)** · **[Discord](#community)**
````

首屏还应放一张 16:9 终端 demo GIF：左侧查询，右侧 provider 诊断 + 引用片段；不要先放架构图。

## 5. Demo 形态

### 5.1 主 demo：60 秒终端 cast

脚本：

1. `npm install --ignore-scripts && npm run build`；
2. 搜 `Beyond Goldfish Memory`，展示 arXiv 结果；
3. 搜 `site:github.com langchain`，展示 GitHub 结果；
4. 打开一条证据，展示 `content.slice(start,end) === quote`；
5. 故意断网/限流，展示 diagnostics 而不是假空结果。

产出：`docs/assets/demo-terminal.gif` + `docs/assets/demo-terminal.mp4` + 文字版 transcript。

### 5.2 第二 demo：MCP 5 分钟接入

给出 Claude Desktop / Cursor 的最小 JSON 配置，展示四个工具：

- `search`
- `fetch`
- `research`
- `crawl_status`

重点不是截图，而是“复制配置 → 重启 host → 问一个问题 → 得到带引用结果”。

### 5.3 第三 demo：离线 eval replay

用 `eval/runs/security-smoke.json` 生成静态 HTML/JSON 页面，展示：

- qrel；
- provider 返回；
- grade；
- citation；
- UNVER/FAIL 原因。

这能证明项目不是“另一个黑盒搜索 demo”。

## 6. 发布渠道

### 6.1 必须

- GitHub Releases：每次 patch 都有 release notes；
- npm：公开包，提供 `npx agent-search-core`；
- MCP Registry / Glama / Smithery：MCP server 与 SDK 入口；
- DSH bundle：独立 bundle 资产与安装文档；
- GitHub Pages / VitePress：开发者 docs 首页。

### 6.2 强烈建议

- Docker Hub：提供 `docker run` 镜像，即使零运行时依赖也可作为 MCP server 分发；
- Homebrew：macOS 本地用户入口；
- awesome-mcp-servers：提交 PR，描述本地优先与证据校验差异；
- npm/GitHub badges：downloads、version、tests、license。

### 6.3 内容渠道

- 发布文：《Local-first search for agents, with citations you can verify》
- 深度文：《Why search results need evidence, not just snippets》
- 对比文：《When to use a search core vs a RAG framework vs a vector DB》
- 评测文：《138 qrels, base/enhanced ablation, and honest UNVER reporting》

## 7. 30 / 60 / 90 天 Star 计划

> 以下为执行目标，不是增长保证。核心指标是“安装 → demo 成功 → 留存/贡献”，star 是结果。

### Day 0–30：把叙事和入口做短

- 公开 GitHub/npm/MCP Registry/DSH bundle；
- 上线新 README 首屏、60 秒 demo、docs 首页；
- 完成 CLI/MCP/DSH 三个 5 分钟 recipe；
- 发布 v0.2.0，提交 HN、Reddit、X、Discord、awesome 列表；
- 目标：**100–300 stars**，npm 周下载 500，MCP 安装 50。

### Day 31–60：证明可嵌入、可复跑

- 发布 Cursor/Claude Desktop/LangChain/LlamaIndex 适配示例；
- 发布 baseline 评测文与“zero runtime dependencies”架构文；
- 做 3 个真实用户 case study；
- 每周 release + office hour，招募 5 名外部贡献者；
- 目标：**500–1,000 stars**，npm 周下载 2,000，MCP 安装 200。

### Day 61–90：建立生态位

- 发布 v0.3.0：provider SDK、社区集成、更完整的 eval 报告；
- 争取 10 个社区 integration/recipe；
- 做 2 场技术分享/播客，发布对比与 benchmark；
- 目标：**1,500–3,000 stars**，npm 周下载 5,000，MCP 安装 500。

### 每周复盘指标

- README 查看 → clone/npm install 转化；
- demo 完成率；
- npm 周下载与留存；
- MCP Registry 安装；
- docs Quickstart 完成率；
- issues/PR/外部贡献者数量；
- star 只是其中之一，不单独追星。

## 8. 风险与反模式

1. **定位过宽**：同时讲 RAG、Agent、MCP、向量、研究循环，会变成“另一个大而全框架”。首屏只讲 evidence search core。
2. **Zero dependency 被误解**：必须明确“零 npm 运行时依赖”，不是零网络/零 API。
3. **Node ≥24 门槛**：公开前评估是否可降低；若不能，README 明确写清。
4. **安装链路过长**：build 后才能跑会伤害转化；优先提供 npx/单行安装。
5. **Docs 过多**：研究文档是资产，但新用户需要短 Quickstart，不要从 STATE 开始读。
6. **只刷 star 不留用户**：目录提交和 launch 带来一次流量，demo/docs 才决定留存。
7. **夸大比较**：不宣称 SOTA、不宣称替代 Google/LangChain；用可复跑 eval 和引用验证说话。

## 9. 最终建议

`agent-search-core` 不应以“第 25 个 RAG 框架”发布，而应占据：

> **Agent 的证据搜索层：本地优先、可核验、零运行时依赖、可嵌入 CLI/MCP/DSH。**

先把 README 首屏、60 秒 demo、npx 安装和 MCP recipe 做短，再靠评测、引用完整性和本地优先隐私叙事建立差异化。Star 计划围绕“可运行 demo → 可复跑证据 → 可嵌入集成”推进，而不是靠功能清单和 badge 墙。
