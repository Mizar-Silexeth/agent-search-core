# DECISIONS

## D-001 · 核心必须自建或 MIT（2026-11-30）
- 背景：主人要求核心资产自主可控，不希望被 AGPL 或托管服务绑定。
- 选择：核心只使用自建代码或 MIT/Apache-2.0/BSD 组件。
- 否决：复制 SearXNG/Mwmbl/Stract 的 AGPL 代码进入核心。
- 证据：主人本轮指令。

## D-005 · 第二轮修复以证据完整性与 SSRF 为先（2026-12-01）
- 背景：八线独立验收与跨线审查发现 owner/author、citation offset、日期滚动、去重混源、site allowlist 可被 query 扩大等问题。
- 选择：先修 critical/high evidence integrity 与 SSRF，再修分数融合、去重、预算、能力声明。
- 否决：把“测试全绿”当成可上线；独立验收已证明 fixture 全绿仍可有语义错误。
- 状态：accepted。

## D-002 · 八条垂直 provider 线并行（2026-11-30）
- 选择：GitHub、npm、Arxiv、官方文档、安全公告、RSS 新闻、用户站点、本地知识库。
- 理由：Agent 搜索的高价值场景，且可独立验收。
- 状态：accepted。

## D-003 · SearXNG 仅可选适配器（2026-11-30）
- 选择：不把 SearXNG 放进核心依赖图。
- 理由：AGPL、上游依赖、可控性不足。
- 状态：accepted。

## D-004 · Exa/Tavily 仅质量参照（2026-11-30）
- 选择：不把 Exa/Tavily API 作为运行时依赖。
- 理由：托管索引不可控；开源部分只是客户端。
- 状态：accepted。

## D-006 · v0.1.0 本地验收通过，公开范围待确认（2026-12-01）
- 证据：116/116 单测、offline eval 8/8、core 独立复验 PASS、零运行时依赖。
- 选择：先完成本地可运行交付；公开仓库/托管服务不自动开启。
- 理由：公开发布涉及品牌、托管成本和长期维护承诺，需主人确认。
- 状态：accepted。

## D-007 · v0.2 扩展为独立 Agent 搜索基础设施（2026-12-01）
- 背景：主人要求独立爬虫/索引、真实 qrels、LLM 规划、语义检索、重排、多轮研究、claim citation、CLI/MCP/DSH。
- 选择：按七个模块并行，复用老代理；每层必须有消融，默认 off 直到证明增益。
- 否决：引入 AGPL/GPL 核心依赖；把 SearXNG/Exa/Tavily 变成唯一后端。
- 状态：accepted。

## D-008 · v0.2.0 本地验收通过（2026-12-01）
- 证据：208/208 单测、offline eval 8/8、eval-v2 self-test PASS、六组独立复验 PASS、全链路集成 PASS、零运行时依赖。
- 选择：提交并打 tag `v0.2.0`；公开仓库/托管服务仍待主人确认。
- 状态：accepted。

## D-009 · v0.2.0 公开发布与托管（2026-12-01）
- 证据：GitHub repo/release、CI success、MCP SDK interop、DSH/GUI 安装链、公网 health/auth probe。
- 选择：公开 GitHub release；启用带 Bearer 鉴权的 quick tunnel 托管。
- 状态：accepted。

## D-010 · v0.3 第一梯队与 star 冲刺（2026-12-01）
- 背景：主人要求继续学习第一梯队项目，迁移所有高价值能力，并对封闭产品做合法行为级逆向。
- 选择：四条研究线先行；实现阶段只选择有基准收益和产品差异化的能力。
- 边界：不复制专有源码、不绕过访问控制、不调用付费 API；star 是结果，不承诺数量。
- 状态：accepted。

## D-011 · v0.3.0 产品化验收（2026-12-01）
- 证据：273/273 单测、build/typecheck、offline eval 8/8、benchmark self-test、demo answer/metrics 公网探针。
- 选择：发布 v0.3.0；保留 synthetic demo 与 ephemeral quick tunnel；npm 发布等待登录。
- 状态：accepted。
