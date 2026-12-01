# 八条 Provider 线架构审查

## 0. 范围、方法与结论

本轮完整读取了八条 provider 线的全部实现、对应研究笔记和独立验收笔记，并交叉核对了核心契约、编排器、去重/排序工具及九组测试。没有修改代码；唯一写入文件是本报告。

本轮补跑了只读命令 `npm run typecheck`，当前结果为通过。研究笔记中 npm/news 所记录的 full build/typecheck 失败是并发开发期间的历史状态，不能继续当作当前阻塞；但笔记中已复现的证据完整性缺陷，在当前源码中仍然存在。

**总体判断：八条线作为“独立 fixture provider”基本成形，但还不适合作为统一的 Agent 搜索核心直接上线。** 当前最大的跨线风险不是单条线能不能跑，而是：

1. 不同 provider 的分数不可比，统一排序会让 arXiv、npm、knowledge 等低分尺度结果系统性靠后。
2. 全局去重会把不同来源的 `content` 与 `citations` 混在一起，产生“引用真实存在、但偏移不对应当前正文”的伪证据。
3. site 允许查询参数直接扩大 allowlist，且没有私网/回环/DNS 解析地址约束；一旦作为服务暴露，构成 SSRF 面。
4. knowledge 的本地文件读取边界依赖配置可信，且当前大小限制不能覆盖文件增长竞态，分块计算也没有真正的计算量上限。
5. 通用 `SearchFilters`、`includeContent`、`limit`、日期和错误语义在八条线之间不一致，调用方无法从契约预知行为。

独立验收笔记的当前口径统计：

| Provider | 笔记结论 | 本轮观察 |
|---|---|---|
| github | FAIL | owner/author 与 citation offset 缺陷仍在 |
| npm | FAIL | publisher/author 缺陷仍在；历史 full-build 阻塞已过时 |
| arxiv | FAIL | 非法日历日期仍会被 `Date.parse` 滚动归一化 |
| docs | PASS | fixture 路径通过；仍有隐藏文本提取和 sitemap 解析器差异 |
| security | FAIL | 无引用正文、日期滚动、KEV `dateAdded` 冒充 `publishedAt` 仍在 |
| news | FAIL | 去重 citations 与所选 content 不匹配仍在 |
| site | PASS | allowlist/redirect 路径通过；查询驱动 allowlist 带来 SSRF 面 |
| knowledge | PASS | 本地引用路径通过；性能、竞态和记忆引擎排序仍有风险 |

## 1. 架构现状

当前调用链是：

```text
SearchQuery
  -> SearchOrchestrator
     -> 按 kind 选择 provider
     -> provider 内部抓取/解析/过滤/局部排序
  -> 全局 dedupeEvidence
  -> 全局 rankEvidence
  -> limit
  -> applyCharBudget
  -> SearchResponse
```

这条链有三层关键假设没有在契约中明确：

- provider 返回的 `score` 可以跨 provider 直接比较；
- 相同 canonical URL 的记录可以安全合并为一个证据；
- 所有 provider 对同一组通用 filters 和 defaults 给出语义一致的结果。

这三条假设目前都不成立。

## 2. 高优发现

### F-01 · High · 跨 provider 分数尺度不可比，统一排序会系统性饿死低分 provider

**证据**

- GitHub 仓库基础分约 1000，issue 约 800，code 约 600，精确仓库名再加 1000：[`src/providers/github/index.ts:533`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/github/index.ts#L533>)、[`:582`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/github/index.ts#L582>)、[`:619`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/github/index.ts#L619>)。
- security 单项可因精确 CVE、KEV、CVSS 得到上百分：[`src/providers/security/index.ts:276-300`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/security/index.ts#L276-L300>)。
- arXiv 使用 `1/(index+1)`：[`src/providers/arxiv/index.ts:201-215`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/arxiv/index.ts#L201-L215>)。
- npm 使用上游 0–1 分：[`src/providers/npm/normalize.ts:197-210`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/npm/normalize.ts#L197-L210>)。
- knowledge 把当前结果归一化到 0–1：[`src/providers/knowledge/index.ts:333-341`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/knowledge/index.ts#L333-L341>)。
- 编排器直接按原始分数排序并切片：[`src/orchestrator.ts:57-60`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/orchestrator.ts#L57-L60>)、[`src/util.ts:64-71`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/util.ts#L64-L71>)。

**影响**

当一次查询同时选择 github/security 与 arxiv/npm/knowledge 时，GitHub 或 security 的高分结果会先占满 `limit`。即使 arXiv 返回的是最相关论文，也可能在全局排序阶段直接消失。这不是 provider 质量问题，而是融合层把“局部排名分数”误当成了“全局相关性概率”。

**建议**

- 最小修复：provider 内部只保留 rank，融合层使用 RRF（reciprocal rank fusion）或按 provider 归一化后的分数。
- 更稳的方案：为每个 provider 返回 `rawScore` 与 `rank`，由融合策略决定权重；不要把 `SearchEvidence.score` 定义为跨源可比值。
- 增加混合 kind 的集成测试，断言每个被选 provider 都有机会进入最终结果。

### F-02 · High · 全局去重破坏 citation/content 一致性，并可能保留错误的 kind

**证据**

[`src/util.ts:28-59`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/util.ts#L28-L59>) 仅按 canonical URL 合并：

- 选最长的 `content`；
- 拼接所有 `citations`，最多 8 条；
- 保留 `existing` 的 `kind/title/provider/id`；
- 不检查 citation 的 `start/end` 是否能在所选 `content` 中还原 quote。

编排器在全局排序前调用该函数：[`src/orchestrator.ts:57`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/orchestrator.ts#L57>)。

news 自己还有一层相同问题的去重：[`src/providers/news/index.ts:454-484`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/news/index.ts#L454-L484>)，独立验收已复现。

**影响**

同一 URL 被 docs/site/news/GitHub 返回时，最终证据可能保留第一个 provider 的 `kind` 和 `id`，却使用另一个 provider 的正文，并附带多个来源的引用。下游高亮器按 `content.slice(start,end)` 展示时会得到错误文本。跨 kind 合并还会把“仓库页面”和“文档页面”静默混为一个证据。

**建议**

- 去重分组键至少包含 `kind + canonicalUrl`，或显式定义跨 kind 合并策略。
- 选定的 `content` 必须来自某一个具体 source；citations 只能保留能在该 content 中验证的引用。
- 如果需要保留多来源引用，改为 `sources: [{provider, content, citations}]`，不要平铺进单一 `citations`。
- 在编排器返回前运行统一 evidence validator：凡有 offset，必须满足 `content.slice(start,end) === quote`；凡有 content，必须有可用 citation。

### F-03 · Critical · site 的查询参数可直接扩大 allowlist，形成 SSRF 面

**证据**

当 provider 没有配置 domains/urls/sitemaps 时，site 直接把 `query.filters.domains` 当作 allowlist：

[`src/providers/site/index.ts:455-465`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/site/index.ts#L455-L465>)

随后自动访问该域的 `/sitemap.xml` 与 `/robots.txt`：

[`src/providers/site/index.ts:412-432`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/site/index.ts#L412-L432>)、[`:490`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/site/index.ts#L490>)

allowlist 只校验 hostname/port/path，不校验 IP 类型：

[`src/providers/site/allowlist.ts:31-65`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/site/allowlist.ts#L31-L65>)

对 localhost 还专门使用 HTTP：

[`src/providers/site/index.ts:418-425`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/site/index.ts#L418-L425>)

**影响**

如果 `SearchQuery.filters.domains` 来自不可信 API 用户，攻击者可让服务请求 `127.0.0.1`、`localhost`、内网 DNS 名或云元数据地址。即使 sitemap 不存在，请求本身已经发出。site 研究笔记明确把该行为列为已实现语义，但没有同步记录“只能由可信调用方使用”的边界。

**建议**

- 默认禁止查询参数扩大网络 allowlist；allowlist 必须来自 operator 配置或显式授权的 per-request policy。
- 对每次解析的 IP 做私网、回环、链路本地、组播和云元数据地址拦截；仅校验 URL hostname 不够。
- 对允许的域名做 DNS 解析后地址校验，并考虑绑定解析结果以降低 DNS rebinding 风险。
- 非回环场景默认 HTTPS；本地测试能力通过显式 option 开启，而不是靠 hostname 猜测。

### F-04 · High · 网络重定向策略不一致，远端响应可把请求转向内网

**证据**

- news 手动跟随任意 HTTP(S) 重定向，无目标域/私网限制：[`src/providers/news/index.ts:226-269`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/news/index.ts#L226-L269>)。
- security 使用默认 redirect 行为：[`src/providers/security/http.ts:60-68`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/security/http.ts#L60-L68>)。
- GitHub 使用默认 redirect 行为：[`src/providers/github/index.ts:347-352`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/github/index.ts#L347-L352>)。
- arXiv 使用默认 redirect 行为：[`src/providers/arxiv/index.ts:125-132`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/arxiv/index.ts#L125-L132>)。
- npm 明确 `redirect: 'error'`：[`src/providers/npm/client.ts:30-38`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/npm/client.ts#L30-L38>)。
- docs/site 手动逐跳校验 scope，是当前最接近安全策略的实现：[`src/providers/docs/http.ts:35-66`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/docs/http.ts#L35-L66>)、[`src/providers/site/http.ts:78-120`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/site/http.ts#L78-L120>)。

此外 GitHub、security、arXiv 的 endpoint 都允许 HTTP；配置错误时 token/API key 可能走明文。GitHub 只拒绝 URL 中的 userinfo，并不禁止 HTTP：

[`src/providers/github/index.ts:242-257`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/github/index.ts#L242-L257>)

**影响**

即使初始 feed/API URL 是可信公网地址，被攻破的上游或中间网络也可通过 `Location` 把后续请求导向内网。默认 fetch 的跨域敏感头剥离不能替代“避免访问内网”的目标。

**建议**

- 抽一个共享 HTTP 层，统一 redirect=manual、逐跳协议/host/IP 校验、超时、字节上限和 retryable 分类。
- 生产模式禁止 HTTP；本地 mock 通过显式 `allowInsecureLocalhost` 开启。
- 对 news 至少禁止重定向到私网/回环；对 API provider 可限制同 origin 或显式 allowlist。

### F-05 · High · knowledge 的本地读取边界依赖配置可信，且结果会泄露绝对路径与正文

**证据**

- `context.config.roots` 覆盖工厂 options：[`src/providers/knowledge/index.ts:221-247`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/knowledge/index.ts#L221-L247>)。
- 证据返回 `file://` URL，并在 metadata 中暴露 `filePath/rootPath/relativePath`：[`src/providers/knowledge/index.ts:303-329`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/knowledge/index.ts#L303-L329>)。
- 静态 symlink 会被跳过，最终 open 使用 `O_NOFOLLOW`：[`src/providers/knowledge/scan.ts:161-163`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/knowledge/scan.ts#L161-L163>)、[`:205-233`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/knowledge/scan.ts#L205-L233>)。
- 但目录 containment 检查与后续 readdir/open 之间存在父目录替换竞态；独立验收也记录了该残留风险：[`docs/research/providers/knowledge-verify.md:57-61`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/docs/research/providers/knowledge-verify.md#L57-L61>)。

**影响**

如果 `SearchContext.config` 可被请求影响，调用方可以借 knowledge provider 读取任意本地目录。即使配置可信，宽泛 root 下的 `.md/.json/.txt` 也可能包含凭据或私人笔记；响应中的绝对路径会进一步暴露主机目录结构。

**建议**

- 把 knowledge 标记为 `local-only/trusted-config-only`，不允许不可信 request config 覆盖 roots。
- 对远程响应默认移除绝对路径与 `file://` URL，只返回相对 locator；需要完整路径时显式开启。
- 如果要承诺“active adversarial mutation 下也绝不越界”，需要基于 dirfd 的 openat/遍历或等效 OS 级 containment，而不是仅靠 realpath 前缀检查。

### F-06 · High · knowledge 的大小限制不是硬上界，分块计算可能退化为 O(n²)

**证据**

文件大小来自 `handle.stat()`，随后直接 `handle.readFile()`，没有限制实际读取字节：

[`src/providers/knowledge/scan.ts:230-251`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/knowledge/scan.ts#L230-L251>)

如果在 stat 与 read 之间文件增长，`maxFileBytes/maxTotalBytes` 可被绕过。

Markdown 的每个章节区间都会重新调用 `buildLineStarts(content)` 扫描整篇内容：

[`src/providers/knowledge/chunk.ts:140-176`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/knowledge/chunk.ts#L140-L176>)、[`:194-199`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/knowledge/chunk.ts#L194-L199>)

所有 chunks 生成后才按 `maxChunksPerFile` 截断：

[`src/providers/knowledge/chunk.ts:42-55`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/knowledge/chunk.ts#L42-L55>)

**影响**

一个 2 MB、包含大量短标题的 Markdown 文件可能触发接近“标题数 × 文件长度”的扫描量；`maxChunksPerFile` 不能限制这一步的计算。文件增长竞态则可能让单个读取突破配置上限。

**建议**

- 使用 `maxBytes + 1` 的有界读取，超过即停止；不要只信 stat。
- 每文件只构建一次 lineStarts，所有区间复用。
- 在生成 chunks 的过程中计数并提前停止，而不是全部生成后 slice。
- 增加“多标题大文件”和“stat 后增长”回归测试。

### F-07 · High · 缺少全局截止时间、总字节、总条目和总诊断预算

**证据**

- news 最多 100 个 feed（默认 20）、单 feed 默认 10 秒、单响应默认 2 MB，并顺序抓取：[`src/providers/news/index.ts:128-147`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/news/index.ts#L128-L147>)、[`:518-523`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/news/index.ts#L518-L523>)。配置上限可到 100 × 20 MB，且没有总字节/总 item cap。
- docs 顺序发现 sitemap，上限可到 64 个、单请求超时上限 120 秒：[`src/providers/docs/options.ts:103-112`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/docs/options.ts#L103-L112>)、[`src/providers/docs/index.ts:257-322`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/docs/index.ts#L257-L322>)。
- site 类似，且 page fetch 有独立并发：[`src/providers/site/options.ts:160-187`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/site/options.ts#L160-L187>)、[`src/providers/site/index.ts:535-554`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/site/index.ts#L535-L554>)。
- arXiv 的 3 秒间隔队列位于单请求 timeout 之前：[`src/providers/arxiv/index.ts:161-183`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/arxiv/index.ts#L161-L183>)。
- 编排器只有 provider 并发数，没有总 deadline 或总 budget：[`src/orchestrator.ts:22-38`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/orchestrator.ts#L22-L38>)。

**影响**

单请求 timeout 只约束一次网络操作，不约束整个 search。外部不传 `AbortSignal` 时，一次搜索可能持续数分钟；news 还可能积累大量候选与诊断。Agent 场景里，这比单 provider 报错更容易拖死主循环。

**建议**

- 在 `SearchContext` 或 orchestrator options 中增加 `deadlineMs/maxTotalBytes/maxTotalItems/maxDiagnostics`。
- provider 内部所有循环都检查剩余 budget；达到预算时返回已收集的部分结果和 `truncated` diagnostic。
- news 必须增加总 item/diagnostic cap，不能只限制 feed 数和单响应大小。

### F-08 · High · 通用 filters/defaults 没有能力声明，跨线语义不一致

**证据**

契约用一组通用字段描述所有 provider：

[`src/types.ts:55-72`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/types.ts#L55-L72>)

但实际行为差异明显：

| 语义 | 当前差异 |
|---|---|
| `includeContent` 默认值 | docs 默认 false；site/knowledge/news 默认 true；github/npm/arxiv/security 只有显式 true 才返回正文 |
| `limit` | 多数 10–100；news 默认 20 且无上限，`limit:0` 可直接返回空；orchestrator 又把 0 改成 1 |
| `since/until/maxAgeDays` | GitHub 用 pushed/updated qualifier；npm/news/security 本地过滤；docs/site 忽略；arXiv/knowledge 忽略 |
| `domains/excludeDomains` | docs/site 支持；其他 provider 忽略 |
| `languages` | 只有 GitHub 支持 |
| `publishedAt` | GitHub repo 用 `pushed_at`；KEV 用 `dateAdded`；docs/site 只把 lastmod 放 metadata；npm 用 package date |
| 空查询 | 有的 warn，有的 error，有的 info；security 允许 metadata-only 查询 |

对应实现可见：[`src/providers/docs/options.ts:33-43`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/docs/options.ts#L33-L43>)、[`src/providers/site/options.ts:48-61`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/site/options.ts#L48-L61>)、[`src/providers/news/index.ts:417`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/news/index.ts#L417>)、[`src/providers/news/index.ts:571-575`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/news/index.ts#L571-L575>)、[`src/providers/knowledge/index.ts:178`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/knowledge/index.ts#L178>)。

**影响**

调用方无法仅凭 `SearchQuery` 判断过滤是否真的生效，也无法预测返回正文量。统一 Agent 提示词预算时，默认正文开启的 provider 会突然放大上下文；统一时间过滤时，部分 provider 会静默忽略。

**建议**

- 在 `SearchProvider` 增加 capability 描述：支持的 filters、默认 `includeContent`、`limit` 范围、日期字段语义、是否 local-only。
- 由 orchestrator 负责统一 defaults，provider 只实现能力范围内的过滤。
- 对不支持的 filter 返回明确 diagnostic，而不是静默忽略。

### F-09 · High · 已复现的证据完整性缺陷仍然存在

当前源码仍包含独立验收笔记记录的以下问题：

| Provider | 缺陷 | 证据 |
|---|---|---|
| GitHub | repository/code 的 owner 被写成 `author` | [`src/providers/github/index.ts:532`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/github/index.ts#L532>)、[`:618`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/github/index.ts#L618>) |
| GitHub | issue text-match citation 的 offset 恒为 0，可能不定位 quote | [`src/providers/github/index.ts:569-570`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/github/index.ts#L569-L570>)、[`:649-656`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/github/index.ts#L649-L656>) |
| npm | publisher 被写成 `author` | [`src/providers/npm/normalize.ts:103-117`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/npm/normalize.ts#L103-L117>) |
| arXiv | 非法日历日期被滚动成另一个合法日期 | [`src/providers/arxiv/atom.ts:332-336`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/arxiv/atom.ts#L332-L336>) |
| security | `includeContent` 可生成零 citation 的正文 | [`src/providers/security/index.ts:319-337`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/security/index.ts#L319-L337>)、[`:403-425`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/security/index.ts#L403-L425>) |
| security | 非法 datetime 滚动；KEV `dateAdded` 被当作 `publishedAt` | [`src/providers/security/parse.ts:57-80`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/security/parse.ts#L57-L80>)、[`:310-323`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/security/parse.ts#L310-L323>) |
| news | 去重后 citations 可不属于所选 content | [`src/providers/news/index.ts:454-484`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/news/index.ts#L454-L484>) |

同类日期滚动风险也存在于 npm 与 news 的 `Date.parse` 归一化：

[`src/providers/npm/normalize.ts:162-166`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/npm/normalize.ts#L162-L166>)、[`src/providers/news/feed.ts:64-68`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/news/feed.ts#L64-L68>)

**影响**

这些不是显示层小问题，而是会直接污染 Agent 证据链：作者归属错误、引用高亮错误、日期被改写、正文没有可核验引用。当前测试有不少只检查 quote 字符串，不检查 offset 是否能从 content 还原。

**建议**

- 先修共享 invariant，再逐线修复：author 只来自真实 author 字段；owner/publisher 放 metadata；日期严格校验 RFC3339/日历；content 与 citations 成对生成。
- 所有 citation 测试增加 `content.slice(start,end) === quote`。
- 在 orchestrator 出口做统一 validation，防止单线回归再次进入最终响应。

## 3. 重复逻辑与隐藏耦合

### F-10 · Medium · HTTP、XML、HTML、sitemap、日期和去重各自重写，已经出现行为分叉

**重复区域**

- HTTP timeout/abort/body limit/redirect：GitHub、npm、arXiv、docs、security、news、site 各写一套。
- XML parser：arXiv、news、docs sitemap、site sitemap 四套。
- HTML extractor：docs 与 site 两套近似实现。
- 日期归一化：arXiv、npm、news、security 四套。
- 去重：news 与全局 `dedupeEvidence` 两套，且都有 citation 混合问题。

**已出现的具体分叉**

1. docs 的 hidden 元素只跳过开始标签，子文本仍会进入正文；site 会进入 skip 状态并跳过子树：
   [`src/providers/docs/html.ts:147-152`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/docs/html.ts#L147-L152>) 对比 [`src/providers/site/html.ts:149-155`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/site/html.ts#L149-L155>)。
2. docs sitemap 使用正则扫描，可能把注释/CDATA 中的伪 `<url>` 当条目；site 使用 token/stack 校验：
   [`src/providers/docs/sitemap.ts:35-71`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/docs/sitemap.ts#L35-L71>) 对比 [`src/providers/site/sitemap.ts:65-107`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/site/sitemap.ts#L65-L107>)。
3. docs/site 都支持 namespace/CDATA，但错误恢复、深度限制和 hidden 处理不同。
4. news Atom 嵌套 author 会把 name/email 直接拼成 `Bobbob@example.com`，因为 `xmlText()` 无分隔符递归拼接：
   [`src/providers/news/xml.ts:213-215`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/news/xml.ts#L213-L215>)。

**建议**

- 共享层只抽“安全 HTTP + 有界读取 + 日期校验 + evidence validator + 去重”这些高价值不变量。
- XML/HTML 若继续自建，至少共享 tokenizer 和测试语料；否则采用许可允许的成熟库，避免四套 parser 的边界差异。
- 不要把 provider 特化逻辑硬塞进共享层；按 capability 组合。

### F-11 · Medium · 错误与 abort 语义不统一，编排器还会丢掉结构化错误

**证据**

- 多数网络 provider 把 abort/timeout 转成 `ProviderDiagnostic`。
- knowledge 在 pre-abort 和搜索中 abort 时直接 reject：
  [`src/providers/knowledge/index.ts:43-47`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/knowledge/index.ts#L43-L47>)、[`:204-205`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/knowledge/index.ts#L204-L205>)。
- orchestrator 把所有 reject 统一变成 `provider_failed`，不保留 `ProviderError.code/retryable`：
  [`src/orchestrator.ts:48-54`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/orchestrator.ts#L48-L54>)。
- security 的诊断码是 `http_error/timeout/aborted` 等通用词，其他 provider 多带 provider 前缀；调用方难以稳定路由：
  [`src/providers/security/index.ts:124-163`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/security/index.ts#L124-L163>)。

**影响**

调用方无法用统一方式判断“用户取消”“可重试上游失败”“配置错误”。knowledge 的取消还会在编排器层变成 error 级 `provider_failed`，与直接调用 provider 的行为不同。

**建议**

- 明确 abort 是 reject 还是 diagnostic，八条线统一。
- orchestrator 保留 `ProviderError` 的 code/retryable/provider，并用统一前缀规范诊断码。
- 区分 caller cancellation 与 upstream failure；取消不应被计为 provider 故障。

### F-12 · Medium · knowledge 记忆引擎没有实现文档所说的 BM25 词频/标题加权，且每次搜索重建索引

**证据**

`searchWithMemory()` 对每个文档调用 `tokenize()`：

[`src/providers/knowledge/engines.ts:96-110`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/knowledge/engines.ts#L96-L110>)

而 `tokenize()` 去重：

[`src/providers/knowledge/chunk.ts:33-35`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/knowledge/chunk.ts#L33-L35>)

因此同一 term 在文档中的频率永远是 1，标题重复三次的 boost 也被吃掉。独立验收已把它记为非阻塞残留，但它意味着 memory 与 SQLite 的排序并不等价。

每次搜索都先全量扫描，再新建 `:memory:` SQLite 或倒排索引：

[`src/providers/knowledge/index.ts:104-171`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/knowledge/index.ts#L104-L171>)、[`src/providers/knowledge/engines.ts:41-48`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/knowledge/engines.ts#L41-L48>)

**建议**

- memory 引擎保留 term frequency；标题权重通过字段化 BM25 或显式 boost 实现。
- 增加持久/缓存索引，按 root、mtime、size 失效；否则大语料每次查询都全量重建。
- 如果暂不缓存，至少在 capability 中明确“每次搜索全量扫描”。

### F-13 · Medium · security 与 GitHub 缺少缓存/限流/退避，容易触发上游限制

**证据**

- security 每次精确 CVE 查询都下载完整 KEV catalog，再并行请求 NVD；非 CVE 查询也只搜索 KEV，但同样每次下载全量：
  [`src/providers/security/index.ts:465-509`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/security/index.ts#L465-L509>)。
- GitHub 每次搜索固定发起 2–3 个并发请求，没有 rate limiter、缓存或 429 退避：
  [`src/providers/github/index.ts:118-146`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/providers/github/index.ts#L118-L146>)。

**影响**

Agent 多轮搜索会重复下载同一 KEV、重复打 GitHub search API。未认证 GitHub 搜索限额较低，容易在短时间内耗尽；security 的全量 JSON 也会放大延迟和带宽。

**建议**

- KEV 使用 TTL + singleflight 缓存；GitHub 使用 token bucket/最小间隔和 `Retry-After`。
- 对 429/5xx 做有上限的退避，并把 retryable 原因写入统一诊断。
- 注意 Arxiv 的限流目前是 provider 实例级；多实例部署仍需共享限流器。

### F-14 · Medium · 核心 options 缺少校验，char budget 在边界值下可能失真

**证据**

orchestrator 构造时直接采用 options，没有校验正数/有限值：

[`src/orchestrator.ts:22-28`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/orchestrator.ts#L22-L28>)

`maxConcurrency` 为 `NaN` 等值时，`Array.from({length: ...})` 可能不执行任何 provider；`maxChars <= 0` 时，`applyCharBudget` 仍可能返回一个带省略号的空 snippet 条目：

[`src/orchestrator.ts:76-98`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/orchestrator.ts#L76-L98>)、[`src/util.ts:78-97`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/util.ts#L78-L97>)

**建议**

- 构造时校验 `maxChars/defaultLimit/maxConcurrency` 为有限正整数，并设合理上限。
- 明确 `maxChars=0` 是返回空还是返回最小元数据；当前实现应至少保证不超预算。

### F-15 · Medium · 包入口与跨线集成测试不足

**证据**

- 包入口只导出 core/types/util，不导出八个 provider factory：
  [`src/index.ts:1-4`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/src/index.ts#L1-L4>)。
- 所有 provider 测试都 deep import `dist/src/providers/...`，没有覆盖统一包入口。
- core 测试只有 registry、失败隔离、简单去重、char budget 等少量用例：
  [`tests/core.test.mjs:26-70`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/tests/core.test.mjs#L26-L70>)。
- 没有混合 provider 的排序、去重引用一致性、统一 filter、abort、总预算测试。

**建议**

- 导出稳定的 provider factories/types，或明确包只提供 core、provider 由宿主组装。
- 增加 cross-line integration suite：混合 kind 排序、同 URL 不同 content、citation offset 校验、部分失败、统一 abort、总字节/时间预算。

### F-16 · Low · 契约与研究文档有漂移

**证据**

- 架构契约写 provider 只能依赖 `src/types.ts` 和 Node 标准库：
  [`docs/01-架构与契约.md:35-44`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/docs/01-架构与契约.md#L35-L44>)。
- provider 任务书又要求使用共享 `stableId`：
  [`docs/prompts/provider-line-v1.md:29-37`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/docs/prompts/provider-line-v1.md#L29-L37>)。
- 实际八条线都依赖 `src/util.ts`。这是契约自相矛盾，不是 provider 单方违规。
- `docs/state/RESEARCH.md` 仍写“待八线 agent 写入”，但八线笔记已存在：
  [`docs/state/RESEARCH.md:14-16`](</Users/mac/难以分类的杂务事宜等/项目源码/agent-search-core/docs/state/RESEARCH.md#L14-L16>)。

**建议**

- 明确允许依赖 `types.ts` 与 `util.ts`，或把 stableId 提升为正式共享契约。
- 更新 state/research 索引，标注当前验收口径和已解决的历史失败。

## 4. 逐线架构评价

| Provider | 主要优点 | 主要风险 |
|---|---|---|
| github | endpoint 失败隔离好；token 处理清楚；响应体有界；code search 无 token 时明确跳过 | 原始分数压制其他线；owner/author 与 citation offset；无限流/退避；默认 redirect |
| npm | 实现简单；无 N+1；日期过滤清楚；错误诊断完整 | publisher/author；默认正文不返回但无能力声明；构造期抛配置错误；日期滚动风险 |
| arxiv | 保守限流与队列取消处理扎实；Atom parser 有深度/节点限制；versionless id 合理 | 分数仅 1/n；忽略通用 filters；日期滚动；默认 redirect；实例级限流 |
| docs | scope/redirect 校验好；citation offset 在单条结果内正确；sitemap 发现完整 | URL/title 预过滤导致 body-only 召回缺失；hidden 子文本泄漏；正则 sitemap 解析较弱；默认不返回正文 |
| security | KEV/NVD 合并设计好；severity 选择确定性；部分源失败隔离好 | 每次下载全量 KEV；content 可无 citation；日期语义错误；诊断码通用；默认 redirect |
| news | feed 间失败隔离好；canonical URL 去重与来源保留好；XML 有深度/节点限制 | 去重 citation 混源；顺序 feed 抓取无总预算；redirect 无内网限制；Atom author 拼接；日期滚动 |
| site | allowlist 逐跳重定向校验最完整；citation offset 正确；sitemap/robots 支持好 | 查询可扩大 allowlist 导致 SSRF；DNS rebinding 未处理；与 docs 重复实现且行为分叉 |
| knowledge | 本地引用可核验；symlink 静态逃逸防护；SQLite/memory 双引擎；边界测试较全 | 全量扫描/重建索引；memory 排序与 SQLite 不等价；文件增长竞态；O(n²) 分块；绝对路径/正文泄露面 |

## 5. 契约合规结论

| 契约要求 | 结论 |
|---|---|
| 不 import 其他 provider | 通过 |
| 网络请求支持 AbortSignal/timeout/有限响应体 | 基本通过；knowledge 为本地 provider，abort 直接 reject，语义不统一 |
| 单 provider 失败不拖垮 orchestrator | 通过；但编排器丢失结构化错误码 |
| 证据具备稳定 id/provider/kind/title/snippet/score | 通过 |
| 有正文时必须给 citations | security 违反；news/global dedupe 会产生引用与正文不匹配 |
| 不编造 citations/dates/authors | GitHub、npm、arXiv、security 违反；npm/news 有同类日期风险 |
| 测试覆盖正常/空/错误/边界 | 单线基本覆盖；跨线融合、SSRF、总预算、文件增长竞态未覆盖 |
| provider 只依赖 types 和标准库 | 契约本身矛盾；实际均依赖 util |

## 6. 建议修复顺序

### P0：先堵安全与证据链

1. 禁止 site 查询参数默认扩大 allowlist；增加私网/回环/IP/DNS 校验。
2. 统一 evidence validator：content/citation 成对、offset 可还原、author 来源真实、日期严格校验。
3. 修全局去重，禁止混合不同 content 的 citations，明确跨 kind 合并策略。
4. 统一 HTTP redirect 策略，生产禁止 HTTP，禁止远端重定向进入内网。

### P1：再修统一搜索行为

5. 用 RRF 或归一化分数替换原始分数全局排序。
6. 增加 provider capability，统一 filters/includeContent/limit/date 语义。
7. 增加全局 deadline、总字节、总 item、总 diagnostic budget。
8. 统一 abort/error/retryable 模型，编排器保留结构化错误。

### P2：性能与可维护性

9. knowledge 有界读取、lineStarts 复用、增量 chunk cap、memory TF 修复、索引缓存。
10. security KEV 缓存与 GitHub 限流退避。
11. 抽共享 HTTP/日期/evidence 校验；统一或替换重复 parser。
12. 补 cross-line integration tests，更新包入口与 state 文档。

## 7. 本轮证据边界

- 本轮只读审查了当前源码、测试与研究笔记，并补跑 `npm run typecheck`（通过）。
- 没有运行会生成 `dist/` 的 build，也没有修改任何代码或测试。
- 历史独立验收中的 live 结果只作为当时证据引用；本报告没有重新访问外部 API。
- 本报告中的 SSRF、资源预算和排序饥饿结论来自源码路径分析；其中 site 查询驱动 allowlist 是代码明确支持的行为，不是推测。
