# SESSIONS

| 时间 | 模块 | 会话/执行者 | 提示词 | 结果 | 证据 |
|---|---|---|---|---|---|
| 2026-11-30 | 核心骨架 | lead | workflow-v1 | in_progress | `src/types.ts` |
| 2026-12-01 | 八线实现+独立验收 | workflow agent-1..18 | provider-line-v1 | 3 PASS / 5 FAIL；跨线许可通过、架构 fail | `docs/research/*-verify.md`, `cross-line-*.md` |
| 2026-12-01 | 第二轮修复（新代理） | workflow agent-19..29 | remediation-v1 | 已中止；部分原子修复落盘 | 主人要求复用老代理 |
| 2026-12-01 | 第二轮收口 | 原班 agent-1..8 | remediation-v1 + 口述修复范围 | PASS | 各线 fix/reverify 报告 |
| 2026-12-01 | Core hardening | search-stack-auditor | core-hardening-v1 | PASS | `core-remediation.md` |
| 2026-12-01 | Core 独立复验 | bench-current-gap | inline probes | PASS | `core-reverify.md` |
| 2026-12-01 | 统一 eval | bench-current-gap | offline/live harness | PASS | `eval-harness.md`，offline 8/8 |
| 2026-12-01 | v0.2 Crawler | agent-7 | task-14 | superseded by final PASS below | — |
| 2026-12-01 | v0.2 Index | agent-8 | task-15 | superseded by final PASS below | — |
| 2026-12-01 | v0.2 Qrels | bench-current-gap + search-history-miner | task-16 | superseded by final PASS below | — |
| 2026-12-01 | v0.2 Planner/Retrieval | bench-retrieval | task-17 | superseded by final PASS below | — |
| 2026-12-01 | v0.2 Research | bench-ai-search | task-18 | superseded by final PASS below | — |
| 2026-12-01 | v0.2 Claim citation | bench-agent-search | task-19 | superseded by final PASS below | — |
| 2026-12-01 | v0.2 Interfaces | search-stack-auditor | task-20 | PASS | `interfaces.md`；191/191 全量 |
| 2026-12-01 | v0.2 Crawler | agent-7 | task-14 | PASS | 11/11 |
| 2026-12-01 | v0.2 Index | agent-8 | task-15 | PASS | 12/12 |
| 2026-12-01 | v0.2 Qrels | bench-current-gap + search-history-miner | task-16 | PASS | 138 qrels + 150 queries |
| 2026-12-01 | v0.2 Planner/Retrieval | bench-retrieval | task-17 | PASS | 16/16 |
| 2026-12-01 | v0.2 Research | bench-ai-search | task-18 | PASS | 8/8 |
| 2026-12-01 | v0.2 Claim citation | bench-agent-search | task-19 | PASS | 11/11 |
| 2026-12-01 | v0.2 Crawler/Index 独立复验 | bench-current-gap | inline probes | PASS | `crawler-index-independent.md` |
| 2026-12-01 | v0.2 Qrels 独立复验 | search-prior-art-scout | audit + replay | PASS | `qrels-independent.md` |
| 2026-12-01 | v0.2 Planner/Retrieval 独立复验 | search-stack-auditor | inline probes | PASS | `planner-retrieval-independent.md` |
| 2026-12-01 | v0.2 Research 独立复验 | bench-retrieval | schema probes | PASS | `research-independent.md` |
| 2026-12-01 | v0.2 Claim 独立复验 | bench-ai-search | 11 probes | PASS | `claim-citation-independent.md` |
| 2026-12-01 | v0.2 Interfaces 独立复验 | bench-agent-search | HTTPS/DNS/DSH probes | PASS | `interfaces-independent.md` |
| 2026-12-01 | v0.2 全链路集成 | bench-retrieval | crawl→index→retrieve→research→claim | PASS | `v2-integration.md` |
| 2026-12-01 | v0.2 最终验收 | lead | build/test/typecheck/eval | PASS | `v2-final-acceptance.md`；208/208 |
| 2026-12-01 | 公开发布与托管 | lead + 老代理 | GitHub/MCP/DSH/GUI/hosting | PASS | repo `Mizar-Silexeth/agent-search-core` |
| 2026-12-01 | v0.3 Star 策略 | search-prior-art-scout | task-21 | in_progress | — |
| 2026-12-01 | v0.3 技术差距 | bench-ai-search | task-22 | in_progress | — |
| 2026-12-01 | v0.3 封闭行为规格 | bench-agent-search | task-23 | in_progress | — |
| 2026-12-01 | v0.3 Benchmark | bench-current-gap | task-24 | in_progress | — |
| 2026-12-01 | v0.3 Answer Engine | search-stack-auditor | task-25 | in_progress | — |
| 2026-12-01 | v0.3 会话感知规划 | bench-retrieval | task-26 | in_progress | — |
| 2026-12-01 | v0.3 Demo UI | agent-4 | task-27 | in_progress | — |
| 2026-12-01 | v0.3 Benchmark 实现 | bench-current-gap | task-28 | in_progress | — |
| 2026-12-01 | MCP Research 修复 | bench-ai-search | task-29 | PASS | 239/239 |
| 2026-12-01 | 浏览器渲染 | agent-7 | task-30 | PASS | crawler 19/19 |
| 2026-12-01 | Semantic cache | agent-8 | task-31 | PASS | 12/12 |
| 2026-12-01 | Demo Answer | agent-4 | task-32 | PASS | demo 15/15 |
| 2026-12-01 | Observability | bench-current-gap | task-33 | PASS | 8/8，全量 273/273 |
| 2026-12-01 | v0.3 最终验收 | lead | build/test/eval/benchmark/demo | PASS | `v0.3-final-acceptance.md` |
| 2026-12-01 | v0.3 分发准备 | lead | screenshots/community/launch/discussions | PASS | commit `dbcf20c`；discussions #1/#2 |
| 2026-12-02 | npm/MCP 分发入口 | lead | bin/server.json/examples/publish workflow | PASS | symlink bin test 10/10 |
| 2026-12-02 | v0.3.1 发布 | lead | pack/release/CI | PASS | 274/274；release `v0.3.1` |
| 2026-12-02 | GitHub Pages 落地页 | agent-4 | task-34 | PASS | Pages built，资产 200 |
| 2026-12-02 | Benchmark Leaderboard | bench-current-gap | task-35 | PASS | 4/4，5 runs |
| 2026-12-02 | Roadmap 反馈 | lead | docs/ROADMAP.md + discussion | PASS | discussion #3 |
| 2026-12-02 | v0.3.2 发布 | lead | Pages/leaderboard/prepare/pack/release | PASS | 278/278；GitHub npx 验证 |
| 2026-12-02 | MCP Directory 提交 | lead | TensorBlock awesome-mcp-servers PR | OPEN | PR #7604 |
| 2026-12-02 | MCP Directory 合并 | lead | Sagargupta16 awesome-mcp-servers PR | MERGED | PR #667，全部 checks PASS |
| 2026-12-02 | Homebrew tap | lead | formula/audit/style/install | PARTIAL | audit/style PASS；install UNVER（sandbox-exec） |
| 2026-12-02 | v0.3.3 发布 | lead | MCP CLI command/examples | PASS | 279/279；GitHub npx MCP handshake |
| 2026-12-02 | v0.3.4 发布 | lead | MCP version metadata | PASS | 279/279；serverInfo 0.3.4 |
| 2026-12-02 | v0.3.4 社区公告 | lead | GitHub Discussions announcement | PASS | discussion #4 |
| 2026-12-02 | Python SDK | bench-agent-search | task-36 | PASS | 9/9；真实 MCP smoke |
| 2026-12-02 | 版本一致性守卫 | lead | check:versions + CI | PASS | 六处版本对齐 |
| 2026-12-04 | 全站搜索恢复复核 | lead | SearXNG restart + real web_search/web_fetch | PASS | Apple/MacBook 查询与 fetch 均成功 |
| 2026-12-04 | Python SDK CI 修复 | lead | stderr drain test race | PASS | 10/10 stress；GitHub CI success |
