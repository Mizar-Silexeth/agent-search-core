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
