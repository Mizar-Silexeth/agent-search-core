# v0.2 真实 qrels 与消融评测

## 1. 数据来源

主查询集来自 DSH 会话历史中的真实 `web_search` 调用：

- 扫描 2485 个会话文件；
- 原始 query 出现 7170 次；
- 大小写不敏感、连续空白折叠去重并过隐私过滤后得到 6325 条唯一查询；
- 最终入选 150 条，全部不同于旧的 HS-001..HS-055；
- 130 条有显式 `expectedSources`，137 条有历史 `topResults`，117 条同时具备两者。

原始查询与溯源元数据：

- `eval/qrels/history-queries.json`
- `eval/qrels/history-queries.md`

外发元数据已去除本机路径、`sessionId`、`callId`、`evidenceFile`、`seq` 与 `resultSeq`。隐私过滤规则保留在 `eval/privacy-filter.mjs`，可由生成命令重复执行。

## 2. 最终 qrels 数量

`eval/qrels.json` 共 **138 条**：

| Provider | 数量 |
|---|---:|
| GitHub | 31 |
| npm | 11 |
| arXiv | 20 |
| docs | 20 |
| security | 3 |
| news | 13 |
| site | 35 |
| knowledge | 5 |
| **合计** | **138** |

标注方法分布：

| 方法 | 数量 |
|---|---:|
| 历史显式期望域 | 130 |
| provider 测试锚点 | 8 |
| 历史 top result 精确 URL | 0 |

历史 `topResults` 不再自动升级为相关性标签。只有同时满足内容重叠与来源约束的观察结果才进入 `candidates`，且 `scored=false`；`topResultsScope="call"` 的候选建议等级降为 1，query-scoped 候选建议等级为 2。候选不参与 Recall/MRR/nDCG。

## 3. 标注方法

### 3.1 显式 URL qrel（grade 3）

只有查询中字面出现的 URL 才进入 `relevant`。当前历史集中没有此类条目；security/knowledge 的精确锚点来自 provider 测试。

### 3.2 域名级 qrel（grade 1）

当只有显式 `site:`、URL host、`github.com`、`npm`、`arxiv` 等约束时，使用域名级 qrel。`mustTitleTerms` 从查询内容中提取，用于缩小域名匹配范围。

生成器会先剥离：

- `site:` 操作符前缀；
- URL 协议与 host；
- 公共域名词和 TLD；
- `github.com`、`learn.microsoft.com` 等仅用于定位站点的词。

因此 `github.com` 单独出现不再支撑候选或相关性判断。若精确 URL 已覆盖某个 domain，该 domain 不再作为额外理想标签。

### 3.3 Candidate（不评分）

历史 top result 只作为 `candidates` 保留：

```json
{
  "url": "https://github.com/example/repo",
  "suggestedGrade": 1,
  "scope": "call",
  "scored": false
}
```

候选用于调试“正确答案是否曾出现”，不参与指标计算，避免用搜索结果再训练搜索结果。

### 3.4 Provider 测试锚点（grade 3）

security 使用现有测试中的真实 CVE/KEV 锚点：

- `CVE-2024-3400`
- `PAN-OS`
- `vendor:"Palo Alto Networks" product:"PAN-OS"`

knowledge 使用现有测试查询与本地可复现锚点：

- `rollback`
- `roll`
- `回滚`
- `cafe`
- `fencedcanarytoken`

对应本地文件位于 `eval/knowledge/`。

### 3.5 Provider 路由修正

- 显式 `site:github.com` 或期望域含 `github.com` → GitHub；
- 期望域含 `arxiv.org` → arXiv；
- 期望域含 `npmjs.com` 且不是 GitHub site 查询 → npm；
- 显式非 GitHub `site:` → site；
- 官方文档域 → docs；
- CVE/KEV 查询 → security；
- 一般“security”新闻或站点查询不会被误送进 CVE provider。

## 4. 配置与 oracle 轨

默认配置位于 `eval/provider-config.json`，docs/site 使用固定、独立于 qrels 的配置：

- docs roots：`https://docs.searxng.org/`
- site domains：`https://www.wikipedia.org/`

`eval-v2.mjs` 不再从 qrel 派生 roots/domains。需要 oracle 配置时，显式传入另一份配置文件：

```bash
node scripts/eval-v2.mjs --config eval/oracle-provider-config.example.json \
  --mode both --out eval/runs/oracle.json
```

oracle 结果必须单独标注，不能与默认固定配置的算法消融混算。

## 5. 指标定义

`scripts/eval-v2.mjs` 实现：

- **Recall@K**：Top-K 中至少命中一个相关证据的 qrel 数 / 已评估 qrel 数；
- **MRR@K**：第一个相关证据名次倒数均值；
- **nDCG@K**：使用 `2^grade - 1` 增益；IDCG 不计与精确 URL host 重叠的 domain 标签；
- **UNVER**：没有可用 items，且存在缺配置、provider 抛错或上游错误；
- **FAIL**：provider 正常工作或有可用 items，但锚点未命中；
- **Stability**：variant 成功率与错误率单独报告，不用于把 enhanced 结果整体降为 UNVER。

Enhanced 只要融合出可用 items，就按结果判 PASS/FAIL；variant 错误只进入 diagnostics 与 stability。

## 6. Base / Enhanced 消融

### Base

- 使用原始 query；
- 直接调用对应 provider；
- 保持 provider 返回顺序；
- 取 Top-K 评估。

### Enhanced

- 生成确定性查询变体：原查询、去 filler、前 4 词、前 2 词、最长标识符；
- 每个变体调用同一 provider；
- 按 query variant 做 RRF（`k=60`）；
- 合并候选用 `evidenceKey` 去重，并通过 `dedupeEvidence` 原子选择赢家；
- 最后按融合分与 provider score 排序；
- 任一 variant 失败不否决其他成功变体的融合结果。

Enhanced 当前是评测脚本内的最小消融管线，不依赖 planner/retrieval 模块。后续可以替换为 v0.2 正式 QueryPlanner/HybridRetrieval/Rerank，而保持 qrels 与指标不变。

## 7. 使用方式

指标与状态语义自检：

```bash
node scripts/eval-v2.mjs --self-test
```

本地 knowledge 确定性消融：

```bash
node scripts/eval-v2.mjs --provider knowledge --mode both --limit 5 \
  --out eval/runs/knowledge-smoke.json
```

真实上游 smoke：

```bash
node scripts/eval-v2.mjs --provider npm --mode both --limit 3 \
  --out eval/runs/npm-smoke.json

node scripts/eval-v2.mjs --provider security --mode both --limit 3 \
  --out eval/runs/security-smoke.json
```

全量 live 消融：

```bash
node scripts/eval-v2.mjs --mode both --out eval/runs/full.json
```

离线复算已保存结果：

```bash
node scripts/eval-v2.mjs --replay eval/runs/full.json
```

## 8. 本轮验证记录

- `npm run build`：PASS；
- `npm test`：208/208 PASS；
- `npm run typecheck`：PASS；
- `npm run eval`：8/8 PASS；
- `eval/qrels.json`：138 条，覆盖 8 条 provider；
- 历史精确 URL 自动提升：0 条；
- 未评分 candidate：13 条 case，共 14 个 URL；
- 本机路径、sessionId、callId、evidenceFile 扫描：0 命中；
- `node scripts/eval-v2.mjs --self-test`：PASS；
- knowledge smoke：base/enhanced 均 5/5 PASS，指标全 1.0；
- npm live smoke：base/enhanced 均 3/3 PASS；
- security live smoke：base/enhanced 均 3/3 PASS；Recall@10=1.0，MRR@10≈0.404，nDCG@10≈0.530；
- 三份 smoke 结果均可用 `--replay` 离线复算；
- docs 固定配置 smoke：请求 `https://docs.searxng.org/sitemap.xml`，未从 qrel 注入 NVIDIA 域，结果为诚实 FAIL/无匹配。

## 9. 限制

- 130 条 domain-level qrel 仍有噪声，适合做回归与相对比较，不适合宣称绝对 SOTA。
- 历史 candidate 只是观察值，不参与指标；人工复核后可另建高置信精确 qrel 集。
- 本次没有执行 138 条全量 live 消融，避免上游限流；脚本已支持全量运行与结果落盘。
- docs/site 的默认固定配置只覆盖固定语料，绝对指标代表该部署配置，不代表所有站点。
- knowledge 的历史“security/技术”查询不属于本地知识库，已从 knowledge qrel 排除，只保留可复现测试锚点。
