# Crawler / Index 独立验收

- 验收日期：2026-12-01
- 范围：`src/crawler/**`、`src/index/**`、`tests/crawler.test.mjs`、`tests/index.test.mjs`
- 约束：未修改源码、测试或配置；按验收要求运行 build，唯一新增文档为本文件
- 总结论：**PASS**

## 1. 命令级验收

| 命令 | 结果 | 证据 |
|---|---|---|
| `npm run build` | **PASS** | 退出码 0，`tsc -p tsconfig.json` 无错误 |
| `node --test tests/crawler.test.mjs` | **PASS** | 12 tests，12 pass，0 fail |
| `node --test tests/index.test.mjs` | **PASS** | 12 tests，12 pass，0 fail |
| `npm run typecheck` | **PASS** | 退出码 0，`tsc -p tsconfig.json --noEmit` 无错误 |

## 2. Inline probe 验收

探针直接导入 `dist/src/crawler/index.js`、`dist/src/crawler/network.js`、`dist/src/crawler/http.js` 与 `dist/src/index/index.js`，使用独立构造的规则、mock server、临时 SQLite 文件与向量数据，不复用测试 helper。

### 2.1 Robots — **PASS**

直接验证 longest-match、allow tie-break、wildcard 与 end anchor：

```text
/public/page                         -> allow
/public/private/secret               -> disallow
/public/private/open.json            -> allow
/data.json?x=1                       -> disallow
```

集成验证：本地 server 的 `robots.txt` 禁止 `/private/`，crawler 对 `/private/page` 返回 `blocked`，页面请求数为 0。

```json
{
  "robotsMatcher": "PASS",
  "robotsIntegration": {
    "state": "blocked",
    "privatePageHits": 0
  }
}
```

源码证据：

- 规则解析与最长匹配：[src/crawler/robots.ts:60–131](<../../src/crawler/robots.ts#L60-L131>)
- 每次请求前检查 robots：[src/crawler/index.ts:357–377](<../../src/crawler/index.ts#L357-L377>)

### 2.2 私网与重定向 — **PASS**

- 默认策略拒绝 `127.0.0.1` 与 `10.0.0.1`；
- 显式 `allowInsecureLocalhost: true` 时允许回环；
- 公网起点返回 302 到 `http://127.0.0.1/steal` 时，第二次 fetch 未发生，错误码为 `redirect_blocked`。

```json
{
  "networkPolicy": {
    "loopbackBlocked": true,
    "privateBlocked": true,
    "redirectBlocked": true,
    "redirectFetches": 1
  }
}
```

源码证据：

- 地址分类与策略闸门：[src/crawler/network.ts:200–225](<../../src/crawler/network.ts#L200-L225>)
- 手动重定向与每跳复验：[src/crawler/http.ts:86–233](<../../src/crawler/http.ts#L86-L233>)

### 2.3 增量 crawl 与 frontier 持久化 — **PASS**

同一个带 ETag 的页面：

1. 首次 crawl：`indexed`，1 份文档，页面请求 1 次；
2. 第二次非 force crawl：`skipped`，页面请求仍为 1；
3. force crawl 带 `If-None-Match`：`not-modified`，页面请求变为 2；
4. 关闭并重开同一 SQLite frontier：`indexed=1`，再次非 force crawl 仍为 `skipped`，页面请求保持 2。

```json
{
  "incrementalCrawl": {
    "firstIndexed": 1,
    "secondState": "skipped",
    "forcedState": "not-modified",
    "pageHits": 2,
    "reopenedIndexed": 1,
    "reopenedState": "skipped"
  }
}
```

源码证据：

- seed skip 与 crawl 主循环：[src/crawler/index.ts:201–261](<../../src/crawler/index.ts#L201-L261>)
- 条件请求与 304 处理：[src/crawler/index.ts:342–390](<../../src/crawler/index.ts#L342-L390>)
- frontier 持久化与重开恢复：[src/crawler/frontier.ts:64–100](<../../src/crawler/frontier.ts#L64-L100>)、[src/crawler/frontier.ts:222–250](<../../src/crawler/frontier.ts#L222-L250>)

### 2.4 FTS5 中文 — **PASS**

写入未分词中文内容：

```text
# 运维

## 回滚

执行回滚流程以恢复服务。
```

查询 `回滚` 返回 1 条，heading 为 `## 回滚`，原文保持未加空格的中文。

```json
{
  "fts5Chinese": {
    "hits": 1,
    "heading": "## 回滚",
    "content": "## 回滚\n\n执行回滚流程以恢复服务。\n"
  }
}
```

源码证据：

- CJK 字符仅索引副本加空格：[src/index/text.ts:21–24](<../../src/index/text.ts#L21-L24>)
- FTS5 查询与 BM25 排序：[src/index/sqlite-index.ts:215–240](<../../src/index/sqlite-index.ts#L215-L240>)
- 写入 FTS5 使用 `textForIndex`：[src/index/sqlite-index.ts:471–475](<../../src/index/sqlite-index.ts#L471-L475>)

### 2.5 向量 cosine — **PASS**

写入四个向量：`[1,0]`、`[0,1]`、`[0.8,0.2]`、`[0,0]`。查询 `[1,0]`：

```json
{
  "vectorCosine": {
    "order": [
      "https://example.com/x",
      "https://example.com/diagonal",
      "https://example.com/y",
      "https://example.com/zero"
    ],
    "scores": [1, 0.970143, 0, 0],
    "filtered": [
      "https://example.com/x",
      "https://example.com/diagonal"
    ]
  }
}
```

`minScore=0.5` 正确过滤后两项。

源码证据：

- cosine 公式与零向量处理：[src/index/vectors.ts:40–55](<../../src/index/vectors.ts#L40-L55>)
- Float32 BLOB 解码、维度检查与排序：[src/index/sqlite-index.ts:243–269](<../../src/index/sqlite-index.ts#L243-L269>)

### 2.6 Index 持久化 — **PASS**

临时 SQLite 文件写入 1 个文档、1 个 chunk、1 个向量后关闭；重开后：

```json
{
  "persistence": {
    "documents": 1,
    "vectors": 1,
    "lexicalHits": 1,
    "vectorHits": 1
  }
}
```

源码证据：

- 数据库打开与 schema 初始化：[src/index/sqlite-index.ts:84–97](<../../src/index/sqlite-index.ts#L84-L97>)
- 文档/chunk/vector 读取与统计：[src/index/sqlite-index.ts:272–337](<../../src/index/sqlite-index.ts#L272-L337>)
- 持久表与 FTS5 schema：[src/index/sqlite-index.ts:369–420](<../../src/index/sqlite-index.ts#L369-L420>)

## 3. 最终判定

| 验收项 | 判定 |
|---|---|
| build | PASS |
| crawler 定向测试 12/12 | PASS |
| index 定向测试 12/12 | PASS |
| typecheck | PASS |
| robots 规则与集成 | PASS |
| 私网与重定向阻断 | PASS |
| 增量 crawl 与 304 | PASS |
| frontier 重开持久化 | PASS |
| FTS5 中文 | PASS |
| 向量 cosine 与 minScore | PASS |
| index 重开持久化 | PASS |

**Overall：PASS。** 本轮未发现阻断交付的问题。

## 4. 残余风险

- crawler 文档已明确：网络策略校验与 `fetch` 的 DNS 解析仍存在 TOCTOU/DNS rebinding 窗口；本轮验证的是“请求前分类 + 每跳重定向复验”，不是连接时 DNS 固定。该风险与当前契约一致，不冒充已关闭。
- HTML 抽取是 bounded stdlib 实现，不是完整 HTML5/DOM 解析器；复杂动态页面可能抽取较少文本。
- 向量检索是暴力 cosine，适合当前规模；大规模语料需要 ANN 或独立向量引擎。
