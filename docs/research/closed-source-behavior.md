# 封闭 Agent 搜索产品：行为级逆向规格与干净室实现优先级

> 日期：2026-12-01 UTC  
> 范围：Exa、Tavily、Perplexity、Kagi，补充 Firecrawl。  
> 方法：只使用公开 API 文档、公开 OpenAPI、开源客户端/MCP 源码与静态 schema 提取。  
> 未调用任何付费 API，未绕过访问控制，未读取或复制专有服务端源码。

## 0. 边界与结论

本文描述的是**可观察契约**：请求字段、响应形状、排序控制、引用形态、错误与空结果语义。它不是对产品内部 ranking、索引、模型或爬虫实现的复刻。

核心结论：

1. **四家产品都把“搜索”与“读取正文”分开**：Search 返回 URL、标题、摘要/高亮；Contents/Extract/Context/Scrape 返回正文。干净室实现也应保持这条边界。
2. **排序细节不公开，但排序控制公开**：域过滤、时间过滤、类别、搜索深度、个性化 lens/boost 是稳定契约；秘密评分函数不应模仿。
3. **引用形态分两层**：搜索结果层是 `url + snippet/highlights`；生成答案层才有正式 citation/annotation。干净室实现应先统一证据对象，再考虑答案引用。
4. **空结果不是错误**：四家都允许 HTTP 200 + 空列表/空 data。错误必须是独立的 `isError`/错误 envelope。
5. **开源客户端存在契约漂移**：Tavily MCP 丢 `failed_results` 与 score；Perplexity MCP 发送当前 Search 文档未列出的 `max_tokens_per_page`；Kagi MCP 的错误解析键与 OpenAPI 不一致。不能把客户端 bug 当成产品契约。
6. **最值得先实现的是 P0 契约层**：统一 SearchRequest/SearchResponse/EvidenceCitation/Error，硬过滤、空结果、token 预算、分页与最终 URL。排序模型和深度研究放后面。

## 1. 证据来源与许可

| 产品 | 公开文档/协议 | 开源客户端 | 许可/维护 |
|---|---|---|---|
| Exa | [Search API](https://docs.exa.ai/reference/search)、[Contents API](https://docs.exa.ai/reference/get-contents) | [exa-mcp-server](https://github.com/exa-labs/exa-mcp-server) `dc5119ddb8b2`、[exa-js](https://github.com/exa-labs/exa-js) `caa21af54f74` | MIT；2026-12-01 活跃 |
| Tavily | [Search API](https://docs.tavily.com/documentation/api-reference/endpoint/search)、[Extract API](https://docs.tavily.com/documentation/api-reference/endpoint/extract) | [tavily-mcp](https://github.com/tavily-ai/tavily-mcp) `a65282ee41f1`、[tavily-js](https://github.com/tavily-ai/tavily-js) `1ffdb04a0966` | MIT；2026-11-18 活跃 |
| Perplexity | [Search API](https://docs.perplexity.ai/api-reference/search-post)、[Agent API](https://docs.perplexity.ai/api-reference/agent-post) | [perplexityai/modelcontextprotocol](https://github.com/perplexityai/modelcontextprotocol) `51c650ae7551` | MIT；2026-11-25 活跃 |
| Kagi | [Search API 文档](https://help.kagi.com/kagi/api/search.html)、[OpenAPI YAML](https://kagi.com/api/docs/_bundle/openapi.yaml?download) | [kagimcp](https://github.com/kagisearch/kagimcp) `4345fc8d8870` | MCP MIT；2026-11-24 活跃。生成客户端仓库无 SPDX，仅读协议，不复制代码 |
| Firecrawl | [Search API](https://docs.firecrawl.dev/api-reference/endpoint/search)、[Scrape API](https://docs.firecrawl.dev/api-reference/endpoint/scrape) | [firecrawl-mcp-server](https://github.com/firecrawl/firecrawl-mcp-server) `9883fbde7379` | MIT；2026-11-29 活跃 |

所有 star 数字只用于说明生态规模，不作为行为证据。

## 2. 横向行为矩阵

| 维度 | Exa | Tavily | Perplexity | Kagi | Firecrawl |
|---|---|---|---|---|---|
| 搜索返回 | title/url/published/author/highlights/text/summary | title/url/content/score/raw_content/date/id | title/url/snippet/date/last_updated | 分类结果 title/url/snippet/time/props | 分类结果 title/url/description，可选 markdown/html |
| 正式引用 | highlights + URL；合成输出有 grounding | content chunks + URL | Search snippet + URL；Agent annotations + search result id | snippet + 直链 URL；无 citation 对象 | markdown/highlights + URL；无统一 citation 对象 |
| 排序控制 | type/category/include/exclude/date/additionalQueries | search_depth/topic/time/domain/exact_match | search_type/country/language/domain/recency/snapshot | workflow/lens/personalizations/time/region | sources/categories/domain/time/location |
| 空结果 | 200 + 空 results；MCP 成功提示 | 200 + 空 results；Extract 可全失败 | 200 + 空 results；snapshot 可无结果 | 200 + data 分类缺失/空 | 200 + success:true + 空 data 分组 |
| 错误 envelope | requestId/error/tag | detail.error 或 detail[] | error.message/type/code | meta + error[] | success:false + code/error/jobId |
| 限流 | 429；MCP 免费层带 meta | 429/432/433/434；keyless envelope 可带 retry | 429；Agent 也有 status/error | 429；MCP 重试并尊重 Retry-After | 429；keyless 结构化恢复 |
| 正文入口 | Contents | Extract | Context / Agent fetch_url | Extract | Scrape |
| 缓存/新鲜度 | maxAgeHours/snapshotAsOf | max_age_hours | snapshot_as_of/max_age_seconds/cache_only | 搜索 timeout；Extract 独立 | maxAge/minAge |

## 3. Exa

### 3.1 行为规格

**Search 请求**

| 字段 | 语义 |
|---|---|
| `query` | 必填，自然语言查询；建议描述理想页面，而不是只给关键词 |
| `type` | `auto / lite / deep-lite / deep / instant / fast / deep-reasoning`；`auto` 默认，`lite` 低延迟缓存索引 |
| `numResults` | 默认 10，公开上限 100 |
| `category` | company/publication/news/personal site/financial report/people |
| `includeDomains / excludeDomains` | 支持 hostname、路径前缀、`*.subdomain`；文档明确建议用它们替代 `site:` |
| `startPublishedDate / endPublishedDate` | ISO 8601 发布时间过滤 |
| `additionalQueries` | 仅 deep-search 类型，1–10 条额外查询 |
| `contents` | text/highlights/summary/extras/subpages/freshness |
| `maxAgeHours` | -1 永远缓存；0 实时；省略时缓存优先、未缓存才 live |
| `snapshotAsOf` | 返回该时间点之前的历史版本，不触发 live fetch |
| `outputSchema` | 合成结构化输出；非 lite |

**Search 响应**

- `results[]`：`title / url / publishedDate / author / id / image / favicon / text / highlights / summary / subpages / entities / extras`。
- `output`：合成内容与 `grounding[{field,citations:[{url,title}],confidence}]`。
- `requestId / costDollars / searchTime`。
- `warnings`：请求维护信息，**只进日志，不给模型**。
- `notices`：结果如何产生，例如限制被放宽，**必须给模型**。

**Contents 请求**

- `ids[]` 或 `urls[]` 二选一，1–100 条。
- `text / highlights / summary / extras / subpages / maxAgeHours / snapshotAsOf / livecrawlTimeout`。
- 缓存优先，未缓存自动 live crawl；live 失败时可回退最新缓存。

### 3.2 排序

公开契约只说 `auto` 平衡质量与速度，`lite` 低延迟，`deep` 多步研究。响应可能包含 neural/keyword 成本拆分，但不公开评分公式。客户端保持 API 顺序，不做本地重排。

### 3.3 引用

- 基础证据是 `url + highlights[]`；highlights 是页面中最相关的片段。
- 合成输出才有 `grounding.citations[{url,title}]`。
- MCP 基础搜索把结果渲染成 `Title / URL / Published / Author / Highlights` 文本，不返回结构化 citation offset。

源码证据：[`webSearch.ts:76-84`](https://github.com/exa-labs/exa-mcp-server/blob/dc5119ddb8b2/src/tools/webSearch.ts#L76-L84)、[`webSearch.ts:114-167`](https://github.com/exa-labs/exa-mcp-server/blob/dc5119ddb8b2/src/tools/webSearch.ts#L114-L167)。

### 3.4 错误与空结果

- 文档状态：400/401/402/403/429/500/503。
- SDK `ExaError` 保留 `statusCode/type/code/detail/requestId/tag`；超时是 408 `TimeoutError`，取消是 `AbortError`。
- MCP 只重试 500/502/503/504，最多 2 次指数退避；429 不重试。
- 免费 MCP 429 返回 `isError:true` + `_meta["ai.exa/rateLimited"]=true`。
- 空结果是成功文本：`No search results found. Please try a different query.`

源码证据：[`errors.ts:50-174`](https://github.com/exa-labs/exa-js/blob/caa21af54f74/src/errors.ts#L50-L174)、[`errorHandler.ts:21-140`](https://github.com/exa-labs/exa-mcp-server/blob/dc5119ddb8b2/src/utils/errorHandler.ts#L21-L140)。

### 3.5 干净室可实现

- 统一 `highlights[] -> EvidenceCitation[]`，URL 必须是最终 URL。
- 实现 `warnings` 与 `notices` 的双通道语义。
- 实现 `maxAgeHours/snapshotAsOf` 的新鲜度契约，不复制 Exa 索引。
- 基础搜索默认只返回 highlights；全文按需 Contents。

## 4. Tavily

### 4.1 行为规格

**Search 请求**

| 字段 | 语义 |
|---|---|
| `query` | 必填 |
| `search_depth` | `basic / advanced / fast / ultra-fast`；advanced 最高相关性，ultra-fast 最低延迟 |
| `chunks_per_source` | 1–3；basic/fast 每 chunk 约 500 字符，advanced 约 800；用 `[...]` 连接 |
| `max_results` | 0–20，默认 10 |
| `topic` | `general / news` |
| `time_range / start_date / end_date / max_age_hours` | 时间过滤 |
| `include_domains / exclude_domains` | 域过滤；include 是硬限制 |
| `include_domains_mode` | `restrict` 等模式 |
| `country / language / filter_by_language` | 地域与语言 |
| `include_answer / include_raw_content / include_images / include_favicon` | 返回内容开关 |
| `exact_match` | 只返回包含引号短语的结果 |
| `auto_parameters` | 让服务端自动选择 topic/depth 等 |
| `safe_search` | 安全搜索 |

**Search 响应**

- `query / answer? / images[] / results[] / response_time / auto_parameters? / usage? / request_id`。
- `results[]`：`title / url / content / score / raw_content? / published_date / favicon? / images? / id`。
- `content` 是相关 chunk 拼接，不是整页。

**Extract 请求**

- `urls`：单 URL 或最多 20 个。
- `query?`：对抽取 chunk 重排。
- `chunks_per_source`：1–5，仅 query 存在时有效。
- `extract_depth: basic|advanced`；`format: markdown|text`；`timeout: 1–60s`。
- `include_images / include_favicon / include_published_date / include_usage`。

**Extract 响应**

- `results[]`：成功 URL 与 `raw_content`。
- `failed_results[]`：逐 URL 失败。
- `response_time / usage? / request_id`。
- HTTP 200 也可能 `results: []`；输出顺序不保证。

### 4.2 排序

- `search_depth` 是公开的质量/延迟旋钮。
- `score` 在 API 返回，但文档不承诺跨查询可比。
- `auto_parameters` 表示服务端实际采用的参数。
- MCP 格式化时**丢掉 score**，只保留 title/id/url/content/raw_content/favicon。

### 4.3 引用

- 证据单位是 `url + content`，content 内用 `[...]` 分隔相关 chunk。
- 没有正式 citation offset。
- Extract 的 `failed_results` 是证据完整性的关键：HTTP 200 不代表所有 URL 成功。

### 4.4 错误与空结果

- 文档状态：400/401/422/429/432/433/434/500。
- 432：计划用量上限；433：pay-as-you-go 上限；434：live content fetching 暂不可用，可重试或去掉 freshness 参数走缓存。
- SDK `TavilyRequestError` 保留 `status/body`；keyless envelope 可映射为 `TavilyKeylessLimitError`，带 `retryAfter/capType/continuationPaths`。
- Search 空 `results` 仍是 200；MCP 只输出 `Detailed Results:`，没有显式 `no_results`。
- Extract 全失败仍是 200，必须检查 `failed_results`。

源码证据：[`errors.ts:21-115`](https://github.com/tavily-ai/tavily-js/blob/1ffdb04a0966/src/errors.ts#L21-L115)、[`transport.ts:77-129`](https://github.com/tavily-ai/tavily-js/blob/1ffdb04a0966/src/transport.ts#L77-L129)、[`search.ts:49-110`](https://github.com/tavily-ai/tavily-js/blob/1ffdb04a0966/src/search.ts#L49-L110)、[`extract.ts:22-68`](https://github.com/tavily-ai/tavily-js/blob/1ffdb04a0966/src/extract.ts#L22-L68)。

### 4.5 客户端契约漂移

[`format-results.ts:36-87`](https://github.com/tavily-ai/tavily-mcp/blob/a65282ee41f1/src/format-results.ts#L36-L87) 不输出 `failed_results`，尽管工具描述和 API 文档要求检查它。干净室实现不应复制这个信息丢失。

### 4.6 干净室可实现

- `content` chunk 直接映射为 `snippet/citations`，保留 `[...]` 或结构化 chunks。
- 逐 URL 失败放进 diagnostics，不静默丢弃。
- 默认 basic，按任务选择 advanced/ultra-fast。
- 域过滤作为硬约束；空结果时明确返回 `no_results`，不要输出空标题。

## 5. Perplexity

### 5.1 Search API 行为规格

**请求**

| 字段 | 语义 |
|---|---|
| `query` | 字符串或 1–5 个查询数组；每条 1–8192 UTF-8 bytes |
| `max_results` | 默认 10；web/fast 1–20，people 1–50；多查询共享总上限 |
| `search_type` | `web / fast / people` |
| `country` | ISO 3166-1 alpha-2 |
| `search_language_filter` | 最多 20 个 ISO 639-1 |
| `search_domain_filter` | 最多 200 个 domain/URL；`-` 前缀排除 |
| `search_recency_filter` | hour/day/week/month/year |
| `search_after_date_filter / search_before_date_filter` | MM/DD/YYYY |
| `last_updated_after_filter / last_updated_before_filter` | MM/DD/YYYY |
| `snapshot_as_of` | RFC 3339；不未来、不早于 365 天；不能与 recency/date/people 组合 |
| `display_server_time` | 返回 server_time |

**响应**

- `id`：请求 ID。
- `results[]`：`title / url / snippet / date? / last_updated?`。
- `server_time?`。
- 多查询结果合并为一个 ranked list。
- Search API **不生成答案**；答案与 citations 属于 Agent API。

### 5.2 Agent API 行为规格

- 输入 `input`（字符串或消息/item 数组）、`instructions`、`model/models/effort/profile`、`tools`、`max_steps`、`max_output_tokens`、`stream/background`。
- 输出 `output[]` 可包含 message、search_results、fetch_url_results 等。
- message content part 可带 `annotations[{start_index,end_index,title,type,url}]`。
- `status`：completed/failed/incomplete/in_progress/queued/cancelled。
- `error` 与 `usage` 独立于 HTTP 状态。

### 5.3 排序

- Search API 明确返回 ranked results，但不返回 score，也不公开公式。
- 多查询合并后仍是一个列表；客户端应保留服务端顺序。
- Agent API 的 search_results 是研究过程证据，不是最终答案本身。

### 5.4 引用

- Search：`url + snippet`。
- Agent：inline annotations 带字符区间与 URL；search_results 项带数字 id。
- 官方 MCP 不重写答案正文，而是追加：

```text
Citations:
[1] https://...
[2] https://...
```

如果 id 缺失或冲突，则按 URL 去重后重新编号。这样避免破坏代码、LaTeX 和 slice syntax。

源码证据：[`server.ts:324-390`](https://github.com/perplexityai/modelcontextprotocol/blob/51c650ae7551/src/server.ts#L324-L390)。

### 5.5 错误与空结果

- Search：400/401/429；envelope `{error:{message,type,code}}`。
- Agent：HTTP 200 也可能 `status:failed` 并带 error；stream 有 `response.failed/cancelled/error` 终态。
- Search 空 `results` 是 200；官方 MCP 输出 `Found 0 search results:`，不是错误。
- snapshot 查询明确允许少于 max_results 或零结果。

### 5.6 客户端契约漂移

官方 MCP 的 `performSearch` 发送 `max_tokens_per_page`，但当前公开 Search API 参考没有列出该字段；其 `SearchResponse` 类型还包含 `query/usage`，当前文档响应只列 `id/results/server_time`。这些应标记为客户端假设，不能当成稳定 API 契约。

源码证据：[`server.ts:498-528`](https://github.com/perplexityai/modelcontextprotocol/blob/51c650ae7551/src/server.ts#L498-L528)、[`validation.ts:54-71`](https://github.com/perplexityai/modelcontextprotocol/blob/51c650ae7551/src/validation.ts#L54-L71)。

### 5.7 干净室可实现

- Search 与 Ask/Research 分成不同工具，避免把“ ranked URLs ”和“生成答案”混在一起。
- 引用采用稳定 source id + 字符区间；展示时追加引用表，不改写正文。
- 空搜索结果是成功 `no_results`。
- Agent 错误必须同时检查 HTTP status、response status 和 stream terminal event。

## 6. Kagi

### 6.1 OpenAPI 行为规格

**Search 请求**

| 字段 | 语义 |
|---|---|
| `query` | 必填 |
| `workflow` | `search / images / videos / news / podcasts`；默认 search |
| `format` | `json / markdown`；markdown 仍为实验性 |
| `lens_id / lens` | 内置/分享 lens；lens 选项优先于查询中的 `site:` |
| `lens.sites_included / sites_excluded` | 域限制 |
| `lens.keywords_included / keywords_excluded` | 关键词限制 |
| `lens.file_type / time_after / time_before / time_relative / search_region` | 文件、时间、地区 |
| `timeout` | 0.5–4 秒；越低越快但可能不稳定 |
| `page` | 1–10 |
| `limit` | 1–1024；只限制返回数量，不改变请求量 |
| `filters.region / after / before / safe_search` | 显式过滤，优先于 lens |
| `extract.count / extract.timeout` | 抓取前 N 条正文，额外计费；更新 result.snippet |
| `personalizations.domains` | block/lower/raise/pin，最多 1000 条 |
| `personalizations.regexes` | URL 重写，最多 1000 条 |

**Search 响应**

- `meta`：`trace / node / ms`；文档明确说字段可能变化，不要硬依赖。
- `data`：按类别分组，包括 `search/image/video/podcast/news/adjacent_question/direct_answer/interesting_news/interesting_finds/infobox/code/package_tracking/public_records/weather/related_search/listicle/web_archive`。
- `searchResult`：必填 `url/title`；可选 `snippet/time/image/props`。
- `url` 是直接资源 URL，不是 redirect。
- `props` 是开放元数据。

**错误**

- 400 invalid request；401 unauthorized；403 IP 未授权；429 rate/usage limit；500 internal。
- envelope：`{meta,data?:[],error:[{code,url,message?,location?}]}`。

### 6.2 排序

- 结果是**分类内 ranked order**。
- 公开排序控制是 lens 与 personalizations：block/lower/raise/pin 和 regex 重写。
- 不公开基础 ranking 公式。
- `limit` 在混合 search workflow 中由 MCP 解释为每类别上限，因此总数可能超过 limit；OpenAPI 原文只说“限制返回数量”，这是一个需要固定产品语义的歧义点。

### 6.3 引用

- 证据单位是 `url + snippet`，URL 是直链。
- 没有正式 citation 对象或 offset。
- `extract.count` 会把正文 markdown 写回 `snippet`，因此调用方必须知道当前 snippet 是摘要还是全文。

### 6.4 MCP 客户端行为

- 工具 `kagi_search_fetch` 参数：query/workflow/extract_count/limit/include_domains/exclude_domains/time_relative/after/before/file_type/lens_id。
- 输出只保留 search/news/video/podcast/image 五类；丢弃 related_search、infobox、direct_answer 等。
- 每条只输出 title/url/published/snippet 或 content。
- 重试 429/500/502/503/504，尊重 Retry-After。
- 错误文本带 HTTP status 与 trace id。
- 无 data 时返回字符串 `{}`。

源码证据：[`server.py:187-201`](https://github.com/kagisearch/kagimcp/blob/4345fc8d8870/src/kagimcp/server.py#L187-L201)、[`server.py:385-423`](https://github.com/kagisearch/kagimcp/blob/4345fc8d8870/src/kagimcp/server.py#L385-L423)、[`server.py:436-589`](https://github.com/kagisearch/kagimcp/blob/4345fc8d8870/src/kagimcp/server.py#L436-L589)。

### 6.5 客户端契约漂移

MCP 的 `_format_error_body` 查找 `errors[]`，OpenAPI 的 `errorEnvelope` 字段是单数 `error[]`。干净室实现应以 OpenAPI 为准，并兼容两种形态。

### 6.6 干净室可实现

- 统一分类结果，但默认只返回 web；其他类别按需。
- 实现 domain boost/lower/block/pin 的**接口语义**，不复刻 Kagi 排序。
- 明确 `limit` 是全局还是每类别；产品契约应选择一种并写死。
- 空结果返回 `{results:[],status:"no_results"}`，不要返回 `{}`。

## 7. 补充：Firecrawl

### 7.1 行为规格

- Search：`query / limit / sources / categories / includeDomains / excludeDomains / tbs / location / country / safe / timeout / ignoreInvalidURLs / highlights / scrapeOptions`。
- 默认返回 url/title/description；`scrapeOptions.formats:["markdown"]` 才返回全文。
- 响应：`{success,data:{web,images,news,tools},warning?,id,creditsUsed}`。
- Scrape：`url / formats / onlyMainContent / onlyCleanContent / includeTags / excludeTags / maxAge / minAge / headers / waitFor / mobile / skipTlsVerification / timeout / parsers / actions / location`。
- `maxAge` 默认 2 天，软上限 7 天；`minAge` 只读缓存，无缓存返回 404 `SCRAPE_NO_CACHED_DATA`。

### 7.2 排序、引用、错误、空结果

- 结果按 source 分组，组内有 `position`；不公开公式。
- 引用是 URL + description/markdown/highlights，无统一 offset。
- 错误 envelope：`success:false,code,error,jobId/chargeId`；429 可能是简单 `{error:"rate limit"}`。
- Search 200 + `success:true` 可以有空 data 分组。

### 7.3 开源 MCP 的可借鉴点

- 所有工具声明 `outputSchema`，同时返回紧凑 JSON 文本与 `structuredContent`。
- 搜索有总字节预算：先裁正文，再丢低排名结果，仍超限则返回空 data + warning。
- 错误映射为 `invalid_request / unauthorized / insufficient_credits / rate_limited / server_error`。

源码证据：[`server.ts:1995-2072`](https://github.com/firecrawl/firecrawl-mcp-server/blob/9883fbde7379/src/server.ts#L1995-L2072)、[`tool-output.ts:41-64`](https://github.com/firecrawl/firecrawl-mcp-server/blob/9883fbde7379/src/tool-output.ts#L41-L64)、[`search-budget.ts:97-149`](https://github.com/firecrawl/firecrawl-mcp-server/blob/9883fbde7379/src/search-budget.ts#L97-L149)、[`core-http-error.ts:26-87`](https://github.com/firecrawl/firecrawl-mcp-server/blob/9883fbde7379/src/core-http-error.ts#L26-L87)。

## 8. 统一干净室目标契约

### 8.1 SearchRequest

```ts
interface SearchRequest {
  queries: string[]              // 1..N，原查询永远保留
  maxResults: number
  filters?: {
    includeDomains?: string[]
    excludeDomains?: string[]
    publishedAfter?: string
    publishedBefore?: string
    updatedAfter?: string
    updatedBefore?: string
    recency?: 'hour' | 'day' | 'week' | 'month' | 'year'
    languages?: string[]
    country?: string
    categories?: string[]
    safeSearch?: boolean
  }
  freshness?: {
    maxAgeMs?: number
    snapshotAsOf?: string
    cacheOnly?: boolean
  }
  contentMode?: 'snippet' | 'highlights' | 'markdown'
  tokenBudget?: number
  signal?: AbortSignal
}
```

### 8.2 SearchResponse

```ts
interface SearchResponse {
  status: 'ok' | 'no_results' | 'error'
  results: SearchResult[]
  diagnostics: Diagnostic[]
  truncated: boolean
  nextCursor?: string
  requestId?: string
}

interface SearchResult {
  id: string
  url: string                    // final URL
  title: string
  snippet?: string
  publishedAt?: string
  updatedAt?: string
  source?: string
  score?: number                 // 仅同路排序有用，不默认展示
  citations: EvidenceCitation[]
}

interface EvidenceCitation {
  quote: string
  start?: number
  end?: number
  locator?: string
}
```

### 8.3 Error

```ts
interface SearchError {
  code:
    | 'INVALID_REQUEST'
    | 'UNAUTHORIZED'
    | 'FORBIDDEN'
    | 'RATE_LIMITED'
    | 'QUOTA_EXCEEDED'
    | 'TIMEOUT'
    | 'UPSTREAM_UNAVAILABLE'
    | 'CONTENT_FETCH_FAILED'
    | 'UNSUPPORTED_CONTENT'
    | 'INTERNAL'
  message: string
  retryable: boolean
  retryAfterMs?: number
  requestId?: string
  details?: Record<string, unknown>
}
```

### 8.4 必须固定的语义

1. `no_results` 是成功；`error` 才 `isError:true`。
2. `includeDomains` 是硬过滤；`site:` 不能只依赖上游。
3. URL 必须是最终直链；redirect 未解析时标注 `unresolved`，不能静默当最终来源。
4. citation quote 必须能在 content 中还原；带 offset 时 `slice(start,end) === quote`。
5. 默认返回 snippet/highlights，不返回重复 summary + snippet + 全文。
6. 截断必须返回 `truncated` 与续取游标或 `nextStartIndex`。
7. 逐项失败进入 diagnostics；不能因一个 URL 失败丢掉其他成功结果。
8. warnings 与 notices 分开：请求警告只日志，结果限制/放宽必须给模型。

## 9. 干净室实现优先级

### P0：契约与证据正确性

1. **统一 SearchRequest/SearchResponse/EvidenceCitation/Error**  
   验收：四类 provider  mock 能映射到同一结构；空结果、限流、超时、逐项失败语义一致。
2. **硬域过滤、时间过滤、最终 URL**  
   验收：`site:`/includeDomains 无越界；redirect 后仍校验；无 URL evidence 生成稳定 URN。
3. **引用可验证**  
   验收：所有带 offset 的 citation 满足 slice equality；无 offset 自动回填；无证据不得 confident。
4. **token 预算与分页**  
   验收：总字符/token 上限；超限先裁正文再裁结果；返回 nextCursor。
5. **错误 taxonomy 与 Retry-After**  
   验收：429 不无脑重试；5xx 有限退避；401/403/422 不重试；错误带 requestId。

### P1：质量与内容

6. **正文抽取与 Markdown**  
   验收：Readability + Markdown；代码块、标题、列表、链接保留；2–5MiB 上限；SSRF 连接时 DNS pinning。
7. **查询扩展与多查询融合**  
   验收：原查询始终保留；扩展查询失败隔离；URL 去重；RRF；记录实际使用的 queries。
8. **可选本地 rerank**  
   验收：cross-encoder HTTP 超时回退 RRF；分数不跨 provider 直接比较；消融开关默认 off。
9. **缓存与新鲜度**  
   验收：搜索 TTL/LRU、正文 TTL/LRU、singleflight、缓存键包含 filters/freshness；degraded 结果不缓存。
10. **分类与垂直来源**  
    验收：news/code/docs/papers 分类路由；每类有独立预算与失败诊断。

### P2：研究与个性化

11. **异步 Agent/Research loop**  
    验收：plan→retrieve→assess→refine；最大轮数/deadline；partial result；答案引用表不改写正文。
12. **Lens/个性化接口**  
    验收：domain block/lower/raise/pin 的确定性语义；不复制 Kagi 秘密排序。
13. **历史快照与 cache-only**  
    验收：snapshotAsOf 不触发 live；cache miss 明确返回 no_content。

## 10. 明确不做的“逆向”

- 不复刻 Exa neural index、Tavily 私有相关性模型、Perplexity Agent preset、Kagi ranking 或 Firecrawl 渲染集群。
- 不通过探测响应反推 secret scoring 权重。
- 不调用付费 API 做批量行为采样。
- 不绕过登录、付费墙、访问控制或 robots。
- 不复制开源客户端中的专有 API 假定；只复用 MIT 客户端的协议理解与错误处理设计。
- 不把客户端 bug 当契约：Tavily 丢 failed_results、Perplexity 未文档化参数、Kagi 错误键漂移都不照抄。

## 11. 未验证项

- 未调用任何真实付费 Search/Extract/Agent API，因此没有测量线上排序质量、延迟、价格或限流阈值。
- 未验证各家服务端内部 SSRF、redirect、缓存和抽取算法；只能确认公开契约与开源客户端行为。
- Kagi OpenAPI 的 markdown format 明确标为实验性，未验证其长期稳定性。
- Perplexity Agent API 的 citations 依赖模型输出与 search_results id 对应关系；干净室实现需要自己的确定性引用绑定层。
- 本报告是行为规格，不是兼容性认证；正式接入前仍应使用官方 sandbox/免费额度做契约测试。
