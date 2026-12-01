# STATE

## 当前目标

v0.2：独立爬虫/索引、真实 qrels、查询规划、语义检索、重排、多轮研究、claim citation、CLI/MCP/DSH。

## v0.1 基线

- 八条 vertical provider 已完成；
- 116/116 单测；
- offline eval 8/8；
- core 独立复验 PASS；
- 零运行时依赖；
- 提交 `52a6f5b`, `7fc4ce8`。

## v0.2 模块状态

| 模块 | 状态 | Owner | Task / 证据 |
|---|---|---|---|
| 架构契约 | pass | lead | `docs/02-v2架构与契约.md` |
| Crawler / frontier | pass（独立 PASS） | agent-7 | task-14；12/12 + probes |
| Index / FTS5 / vectors | pass（独立 PASS） | agent-8 | task-15；12/12 + probes |
| 真实 qrels / eval v2 | pass（独立 PASS） | bench-current-gap + search-history-miner | task-16；138 qrels + 150 queries |
| Planner / hybrid / rerank | pass（独立 PASS） | bench-retrieval | task-17；20/20 + 边界 probes |
| Research loop | pass（独立 PASS） | bench-ai-search | task-18；13/13 + schema probes |
| Claim citation | pass（独立 PASS） | bench-agent-search | task-19；11/11 + 11 probes |
| CLI / MCP / DSH | pass（独立 PASS） | search-stack-auditor | task-20；MCP/HTTPS/DNS/DSH probes |
| 全链路集成 | pass | bench-retrieval | `v2-integration.md` |
| 最终验收 | pass | lead | `v2-final-acceptance.md` |

## 当前全量证据

- `npm test`：208/208 PASS。
- `npm run build` / `npm run typecheck`：PASS。
- `npm run eval`：8/8 PASS。
- `eval-v2 --self-test`：PASS。
- 运行时依赖：0。
- qrels：138 条；历史 exact 自动标签 0；candidates 不评分。
- 未跑 138 条全量 live，避免限流；replay 与 targeted live smoke 通过。

## 阻塞

- 无。

## 下一步

- 提交并打 tag `v0.2.0`。
- 公开仓库/托管服务等待主人确认。
