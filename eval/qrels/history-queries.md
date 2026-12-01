# 历史真实 web_search 查询集说明

- 生成时间：2026-12-01
- 来源：DSH 会话历史中的真实 `web_search` 调用
- 扫描文件数：2485
- 原始 query 出现次数：7170
- 去重且过隐私过滤后的唯一查询：6325
- 最终入选：150 条，全部不同于旧的 HS-001..HS-055

## 来源与追溯

每条查询保留 `id`、`time`、`category`、`tags`、`expectedSources`、`expectedUrls`、`expectedSourceBasis`、`topResults`、`topResultsScope` 与 `evidenceStrength`。

`topResults` 来自历史 `tool/result`，是观察值，不是人工 qrels。多查询调用标注 `topResultsScope="call"`，表示结果可能来自同调用的兄弟查询。

## 去重规则

- 先按大小写不敏感、连续空白折叠做精确去重。
- 同 query 多条记录优先保留有显式期望来源、有 topResults、时间较新的一条。
- 不做语义去重，避免把真实换词/复现查询误删。

## 隐私过滤（可复跑）

`eval/privacy-filter.mjs` 在生成 qrels 时重新执行以下规则：

- 移除 `sessionId`、`callId`、`evidenceFile`、`seq`、`resultSeq` 等内部溯源字段；
- 移除来源根目录等本机绝对路径；
- 过滤邮箱、IPv4、私钥块、API key/password/token/credential 赋值、本机路径、session/call 标识；
- topResults 只保留公开 URL、标题与最多 500 字符摘要，敏感结果整条删除；
- qrels 的 `source` 只保留相对文件、查询 id、时间、证据强度与期望来源依据。

过滤规则随仓库保留，生成命令可重复执行：

```bash
node eval/generate-qrels.mjs
```

## 分类规则

主分类优先级：`npm → arxiv → github → security → news → docs → site → knowledge`；`tags` 保留多标签。显式非 GitHub `site:` 优先归入 `site`，显式 GitHub 归入 `github`。

## 期望来源边界

- `expectedSources` 只从查询中显式出现的 `site:`、URL host、`github.com`、`npm`、`arxiv` 推导。
- `expectedUrls` 只收录查询中字面出现的 URL。
- `topResults` 可能过时、无关或来自兄弟查询，不自动升级为相关性标签。
- 本文件是查询集与溯源元数据，不是最终相关性判定。

## 数量

| 分类 | 数量 |
|---|---:|
| github | 30 |
| npm | 12 |
| arxiv | 20 |
| docs | 20 |
| security | 20 |
| news | 15 |
| site | 15 |
| knowledge | 18 |

- 有显式 `expectedSources`：130 条
- 有历史 `topResults`：137 条
- 强证据（显式来源 + topResults）：117 条

## 使用建议

- `evidenceStrength=3` 的查询可优先做 domain-level qrel；
- `evidenceStrength=2` 只有显式来源；
- `evidenceStrength=1` 只有历史 topResults，不作为相关性标签；
- `topResultsScope="call"` 的候选必须降级，不能当成该 query 的精确答案。
