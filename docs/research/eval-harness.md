# 统一 eval harness

## 1. 为什么重做

旧 `scripts/eval.mjs` 直接访问真实上游，并把所有异常统一记为 `FAIL`。这会把三类完全不同的问题混在一起：

1. provider 未配置；
2. 真实上游网络/限流/解析失败；
3. provider 已正常工作，但锚点未命中或排名不正确。

因此旧脚本经常得到 `2/8` 或 `3/8`，无法用于判断算法是否回归。

## 2. 默认模式：离线确定性评测

现在 `npm run eval` 默认：

- 在 `127.0.0.1` 随机端口启动本地 mock HTTP server；
- 为 GitHub、npm、arXiv、docs、security、news、site 提供确定性的 HTTP/XML/JSON/HTML 响应；
- 创建临时知识库目录，并复制 `fixtures/knowledge/rollback.md`；
- 每条 provider 使用一个明确锚点；
- 结束后关闭 server 并删除临时目录；
- 不访问真实上游，不依赖 API key、代理或本机模型。

### 八条锚点

| Provider | 离线输入 | 锚点 |
|---|---|---|
| GitHub | mock `/search/repositories` | `asg017/sqlite-vec` |
| npm | mock `/-/v1/search` | `@linxin666/dsh-client-ui-task-board` |
| arXiv | mock Atom feed | `arxiv.org/abs/2107.07567` |
| docs | mock sitemap + `/docs/guide/install` | `Install Guide` |
| security | mock CISA KEV + NVD | `CVE-2024-3400` |
| news | mock RSS | `Local search release` |
| site | mock sitemap + `/site/guide/install` | `Site Install Guide` |
| knowledge | 临时 `rollback.md` | `Rollback` |

离线模式只回答：“provider 的请求构造、解析、归一化、过滤和锚点识别是否正常工作”。它不宣称验证真实上游排名或网络质量。

## 3. 可选 live 模式

```bash
npm run eval -- --live
```

live 模式从 `fixtures/provider-config.json` 读取配置。未配置的 docs/news/site/knowledge，以及真实上游失败，不再标成算法 `FAIL`。

### 状态语义

| 状态 | 含义 |
|---|---|
| `PASS` | 锚点命中 |
| `FAIL` | provider 正常工作，但锚点未命中；属于算法/排序/过滤问题 |
| `UNVER` | 缺配置、provider 抛错、上游网络/HTTP/解析失败，无法判断算法质量 |

退出码：

- 出现 `FAIL`：退出码 1；
- 只有 `PASS` 和 `UNVER`：退出码 0；
- 离线模式出现任何 `FAIL`：退出码 1。

### live 配置示例

`fixtures/provider-config.json` 可以按 provider 配置真实端点、feed、根目录等，例如：

```json
{
  "github": { "token": "" },
  "npm": {},
  "arxiv": {},
  "docs": {
    "roots": ["https://docs.example.com/"],
    "includeContent": true
  },
  "security": {},
  "news": {
    "feeds": [{ "url": "https://example.com/feed.xml", "title": "Example News" }]
  },
  "site": {
    "sitemaps": ["https://docs.example.com/sitemap.xml"],
    "includeContent": true
  },
  "knowledge": {
    "roots": ["./fixtures/knowledge"],
    "engine": "memory"
  }
}
```

knowledge 的相对 roots 会按项目根目录解析。

## 4. 输出

脚本输出 JSON rows，包含：

- `mode`
- `id`
- `provider`
- `status`
- `count`
- `durationMs`
- `titles`
- `urls`
- `diagnostics`
- 离线模式的 `mockRequestCount`
- `UNVER` 原因的 `reason`

示例结尾：

```text
8/8 passed, 0 failed, 0 unverified
```

## 5. 验收记录

本轮最终复验：

```text
npm run build       PASS
npm run eval        8/8 passed, 0 failed, 0 unverified
npm test            116/116 PASS
npm run typecheck   PASS
```

另执行了：

```text
npm run eval -- --live
```

结果为 `3/8 passed, 0 failed, 5 unverified`：npm/arXiv/security 命中；GitHub 因真实仓库搜索上游失败标 `UNVER`；docs/news/site/knowledge 因缺配置标 `UNVER`。没有把环境问题伪装成算法失败。

## 6. 相关文件

- `scripts/eval.mjs`：离线 mock server、临时知识库、live/offline 状态语义与评测主流程
- `fixtures/eval-cases.json`：八条 provider 评测用例与锚点
- `fixtures/provider-config.json`：可选 live 配置
- `fixtures/knowledge/rollback.md`：knowledge 离线锚点
