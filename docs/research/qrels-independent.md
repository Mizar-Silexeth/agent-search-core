# v0.2 qrels 评测集独立复验报告

- 复验时间：2026-12-01
- 复验对象：`eval/qrels.json`、`eval/qrels/history-queries.json`、`eval/generate-qrels.mjs`、`eval/privacy-filter.mjs`、`scripts/eval-v2.mjs`、`eval/provider-config.json`、`docs/research/qrels.md`
- 操作边界：只读复验；未改源码、qrels、配置或运行文件；唯一更新文件为本报告。

## 最终结论

**PASS（六项阻塞问题均已修复；保留非阻塞风险）。**

初审计的 FAIL 结论关闭。当前版本满足：

- 138 条 qrels，数量与去重合格。
- 历史 `topResults` 不再参与评分，只保留为 `scored=false` 的 candidates。
- `strongOverlap` 已剥离协议、host、`site:` 与公共域名词；旧错标案例不再产生精确标签或候选。
- docs/site 使用固定配置，`eval-v2.mjs` 不再从 qrel 派生 roots/domains。
- nDCG IDCG 已去除与精确 host 重叠的 domain 标签。
- enhanced 按融合结果判定 PASS/FAIL，variant 错误单独进入 stability。
- 元数据已脱敏，实际扫描 0 命中。

## 1. 六项问题复验

| 初审计问题 | 修复结果 | 独立证据 | 判定 |
|---|---|---|---|
| topResults 被当 grade 3 | 历史精确 URL 自动提升为 0；130 条历史 qrel 全是 domain-level；3 条精确 URL 均来自 security 测试锚点 | `annotation.method` 仅 `dsh_history_expected_domain` 130 + `provider_test_anchor` 8；`relevant` 精确标签共 3 条 | PASS |
| strongOverlap 域名词作弊 | `contentTokens()` 移除 URL、host、`site:`、TLD/公共域名词 | 旧案例 `Q-HQ-061..064`、`Q-HQ-066..070`、`Q-HQ-123/124` 现在 `relevant=[]`，且无 candidates | PASS |
| docs/site 配置泄漏 | 固定配置写入 `eval/provider-config.json`；`resolveConfig()` 只接收 provider 与 baseConfig | docs roots 固定 `docs.searxng.org`；site domains 固定 `wikipedia.org`；脚本无 `deriveConfig` 或 qrel→config 路径 | PASS |
| nDCG 重复计入 domain | `qrelIdealGrades()` 跳过与精确 host 重叠的 domain | 当前 qrels 精确/domain 重叠 0；self-test nDCG@3=0.5901328219（IDCG 仅精确 grade 3） | PASS |
| enhanced 任一变体错即 UNVER | `classifyStatus()` 有 items 时按相关性判 PASS/FAIL；错误只影响 stability | self-test：`enhancedWithVariantError=PASS`、`enhancedWithoutItems=UNVER`；npm replay enhanced 3/3 PASS | PASS |
| 元数据未脱敏 | 新增 `privacy-filter.mjs` allowlist 与敏感模式过滤；qrels source 仅保留必要字段 | history 无 `sessionId/callId/evidenceFile/seq/resultSeq`；qrels/history 敏感扫描 0 命中 | PASS |

## 2. 数据完整性

- qrels 总数：**138**，≥100。
- provider 分布：arxiv 20、docs 20、github 31、news 13、npm 11、site 35、security 3、knowledge 5。
- 重复 qrel id：0。
- 重复 provider + query：0。
- 历史溯源：130/130 条的 `query/time/evidenceStrength/expectedSourceBasis` 与脱敏后的 history 完全一致。
- 精确 URL：3 条，全部为 security provider 测试锚点；历史精确 URL 0 条。
- domain 标签：130 条；与精确 URL host 重叠：0。
- candidates：13 条 case、14 个 URL，全部 `scored=false`；`eval-v2.mjs` 的 `gradeForItem()` 与 `qrelIdealGrades()` 均不读取 candidates。

## 3. 隐私复验

扫描范围：138 条 query、精确 URL、domain、mustTitleTerms、candidates，以及 150 条 history query/topResults title/snippet。

扫描模式：

- 邮箱、IPv4、本机路径、session/call 标识、private key、secret/token/password 赋值。

结果：**0 命中**。

元数据字段复验：

- history 已无 `sessionId`、`callId`、`evidenceFile`、`seq`、`resultSeq`、`resultTime`。
- qrels history source 仅保留 `type/file/id/time/evidenceStrength/expectedSourceBasis`。
- `privacy-filter.mjs` 可随生成器重复执行，过滤逻辑已落入仓库。

## 4. 指标与消融复验

### 4.1 self-test

```text
selfTest: PASS
@1 recall=0 mrr=0 ndcg=0
@3 recall=1 mrr=0.5 ndcg=0.5901328219387797
enhancedWithVariantError: PASS
enhancedWithoutItems: UNVER
```

### 4.2 replay smoke

| Run | base | enhanced | 结果 |
|---|---|---|---|
| knowledge-smoke | 5 PASS / 0 FAIL / 0 UNVER | 5 PASS / 0 FAIL / 0 UNVER | Recall/MRR/nDCG 全 1 |
| npm-smoke | 3 PASS / 0 FAIL / 0 UNVER | 3 PASS / 0 FAIL / 0 UNVER | @10 指标全 1；旧 429 UNVER 已关闭 |
| security-smoke | 3 PASS / 0 FAIL / 0 UNVER | 3 PASS / 0 FAIL / 0 UNVER | Recall@10=1，MRR@10≈0.404，nDCG@10≈0.530 |

replay 现在还会重新调用 `classifyStatus()`，不再只信任保存的 `row.status`。

### 4.3 knowledge live smoke

本轮额外实时运行：

```bash
node scripts/eval-v2.mjs --provider knowledge --mode both --limit 5
```

结果：base/enhanced 均 5/5 PASS，Recall/MRR/nDCG 全 1，delta 全 0，stability 全 1/0。

## 5. 配置泄漏复验

`eval/provider-config.json` 当前内容：

- docs：固定 `roots=["https://docs.searxng.org/"]`
- site：固定 `domains=["https://www.wikipedia.org/"]`
- knowledge：固定本地 `./eval/knowledge`

`eval-v2.mjs:281-287` 的 `resolveConfig(provider, baseConfigs)` 只做：

1. `structuredClone(baseConfigs[provider] ?? {})`
2. knowledge roots 转为绝对路径

不读取 qrel 的 `relevant`、`relevantDomains` 或 `mustTitleTerms`。因此默认 base/enhanced 轨不存在 oracle 标签泄漏。oracle 配置仅在显式传入独立配置文件时使用。

## 6. 保留风险（非阻塞）

1. **130 条 domain-level qrel 仍有噪声。** `mustTitleTerms` 目前是“任意一个 term 命中”而非全部命中，宽域（github.com/arxiv.org/npmjs.com）的 Recall 仍可能偏乐观；适合回归与相对比较，不适合宣称绝对 SOTA。
2. **固定 docs/site 配置只覆盖固定语料。** 当前指标代表该部署配置，不代表任意文档站/站点。
3. **尚未执行 138 条全量 live 消融。** 本轮只复验 self-test、replay 与 knowledge live smoke；上游全量运行仍可能受 429/超时影响。
4. **隐私过滤是规则式而非语义式。** 当前数据扫描干净，但未来新 history 仍需抽样复核；candidates 的 `suggestedGrade` 不是人工判定，只是调试建议。
5. **生成器会回写脱敏后的 history 文件。** 这是可复现过滤的一部分，但运行生成命令时应注意它并非纯 stdout 工具。

## 7. 最终判定

| 维度 | 判定 |
|---|---|
| ≥100 条 | PASS |
| 来源真实、可追溯 | PASS |
| 去重 | PASS |
| 隐私过滤与元数据脱敏 | PASS |
| grade 标注合理 | PASS（domain-level 噪声作为已知限制） |
| 历史 topResults 当人工 qrels | 否，PASS |
| 指标实现 | PASS |
| base/enhanced 可复跑 | PASS |
| base/enhanced 无配置泄漏 | PASS |

**综合：PASS。六项初审计阻塞问题均已关闭；剩余风险属于评测集噪声、固定语料覆盖与全量 live 稳定性，不构成当前回归/消融管线的阻塞。**

## 8. 本次实际执行命令

```bash
node scripts/eval-v2.mjs --self-test
node scripts/eval-v2.mjs --replay eval/runs/knowledge-smoke.json
node scripts/eval-v2.mjs --replay eval/runs/npm-smoke.json
node scripts/eval-v2.mjs --replay eval/runs/security-smoke.json
node scripts/eval-v2.mjs --provider knowledge --mode both --limit 5
```

以上命令均成功；未写 `eval/runs/*`，未修改 qrels 或源码。
