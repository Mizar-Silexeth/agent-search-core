# v0.3 公开 Benchmark 实现说明

## 1. 交付范围

本轮只新增/修改：

- `benchmark/v0.3/**`
- `scripts/benchmark-v3.mjs`
- `docs/research/benchmark-v3.md`

未修改 provider、core、CLI、测试或 package.json；零第三方运行时依赖，仅使用 Node 标准库与本地 `dist/src/index.js`。

## 2. 公开数据包

`benchmark/v0.3/` 包含：

- `manifest.json`：数据集版本、qrels/splits SHA-256、指标与退出码；
- `qrels.json`：138 条冻结 qrels；
- `splits.json`：100 dev + 38 public-test，确定性分层切分；
- `schemas/`：qrel、run、metrics JSON Schema；
- `configs/`：providers、base、enhanced、oracle 示例与 A0–A9 消融配置；
- `fixtures/offline-cases.json`：八 provider 离线锚点；
- `fixtures/knowledge/`：本地知识库 fixture；
- `runs/`：self-test、offline、replay、live smoke、ablation、demo smoke 结果；
- `leaderboard/README.md`：公开榜单规则。

数据集许可建议 CC-BY-4.0，代码 MIT。公开 qrels 不含本机路径、sessionId、callId 或 evidenceFile。

## 3. 脚本接口

```bash
node scripts/benchmark-v3.mjs --self-test

node scripts/benchmark-v3.mjs --track offline --mode both \
  --repeat 1 --out benchmark/v0.3/runs/offline.json

node scripts/benchmark-v3.mjs --track live --mode both \
  --repeat 3 --split public-test --out benchmark/v0.3/runs/live.json

node scripts/benchmark-v3.mjs --track live --ablation 03-rrf \
  --split dev --out benchmark/v0.3/runs/a3.json

node scripts/benchmark-v3.mjs --track live --ablation matrix \
  --split dev --repeat 3 --out benchmark/v0.3/runs/matrix.json

node scripts/benchmark-v3.mjs --track offline \
  --replay eval/runs/knowledge-smoke.json

node scripts/benchmark-v3.mjs --track demo \
  --input benchmark/v0.3/runs/demo-metrics.sample.jsonl
```

支持参数：

- `--track offline|live|demo`
- `--mode base|enhanced|both`
- `--repeat N`
- `--ablation none|<id>|matrix`
- `--split all|dev|public-test`
- `--config <path>`
- `--provider <id>`
- `--limit N`
- `--k 1,3,5,10,20`
- `--timeout-ms`
- `--max-variants`
- `--replay <run.json>`
- `--baseline <run.json>`
- `--max-unver-rate`
- `--input <demo.jsonl>`
- `--out <run.json>`

## 4. Track 语义

### Offline

- 启动本地 `127.0.0.1` mock HTTP server；
- 为 GitHub/npm/arXiv/docs/security/news/site 提供确定性响应；
- knowledge 使用 benchmark 内置 fixture；
- 不访问公网，用于 CI 与合同回归。

### Live

- 读取冻结 qrels 与 split；
- 使用固定 provider 配置，不从 qrel 派生 roots/domains；
- 支持 repeat 与 A0–A9 消融；
- A6–A9（planner/hybrid/rerank/research）当前标记 `planned`，输出 UNVER，不伪装成已实现。

### Demo

- 读取隐私保护的 JSONL 事件；
- 聚合 401/429/5xx、p50/p95/p99、citation、claim 与 provider failure；
- 不要求记录 query 原文、token 或 IP。

### Replay

- 兼容现有 `eval-v2` 运行文件与 benchmark-v3 运行文件；
- 重新计算状态与 qrel ideal grades，不直接信任旧 `row.status`；
- 旧 run 若未保存 citations，则 citation 指标为 `null`，不伪造。

## 5. 指标

每个 preset/mode 输出：

- `retrieval.@K.recall/mrr/ndcg`
- `latency.p50Ms/p95Ms/p99Ms`
- `citation.precision/coverage`
- `claims.unsupportedRate/uncitedRate`（纯检索为 `null`）
- `reliability.providerFailureRate/timeoutRate/zeroResultRate`
- `stability.variantSuccessRate/variantErrorRate`

Citation 验证规则：

- quote 非空；
- 无 offset 时 quote 原样出现在 content；
- 有 offset 时整数、范围合法且 `slice(start,end) === quote`。

nDCG IDCG 跳过与精确 URL host 重叠的 domain。

Enhanced 只要存在可用融合 items，就按相关性判 PASS/FAIL；variant 错误只进入 diagnostics 与 stability。

## 6. 退出码

| Code | 含义 |
|---:|---|
| 0 | 运行完成 |
| 1 | 相对 `--baseline` 质量回归 |
| 2 | 基础设施错误或 UNVER 超过 `--max-unver-rate` |
| 3 | manifest/schema/config hash 或结构不一致 |

## 7. 本轮验收

```text
node scripts/benchmark-v3.mjs --self-test                 PASS
manifest qrels/splits hash                               PASS
npm run typecheck                                       PASS
npm test                                               238/238 PASS
offline base                                             8/8 PASS
offline enhanced                                         8/8 PASS
replay eval/runs/knowledge-smoke.json                    PASS
live knowledge split=dev repeat=2                        base/enhanced 全 PASS
ablation matrix smoke                                     A0–A5 PASS；A6–A9 UNVER(planned)
demo sample aggregation                                   PASS
```

Offline enhanced：Recall/MRR/nDCG 全 1.0，citation precision 1.0，provider failure 0。

Replay knowledge：base/enhanced 各 5/5 PASS，Recall/MRR/nDCG 全 1.0。

## 8. 限制与下一步

- 130 条 domain-level qrel 仍有噪声，适合回归与相对比较。
- 尚未执行 138 条全量 live benchmark；脚本已支持，受上游限流与网络影响。
- A6–A9 需要接入 planner/hybrid/rerank/research 的正式消融适配器。
- Demo track 当前是聚合器，生产事件采集由 serve 层后续接入。
- Private holdout 尚未发布；公开 public-test 标签可见，需靠 manifest 与版本纪律防止过拟合。
