# GitHub provider 调研与实现记录

## 范围

本线只实现 GitHub 仓库、Issue/PR 与可选代码搜索。运行时只使用 Node 标准库和 GitHub REST API；不引入 Octokit、go-github、SearXNG、Exa 或 Tavily。

## Prior-art 闸门

调研日期：2026-11-30。以下结论来自当时可访问的官方文档与仓库页面；无法确认的字段标为 `UNVER`。

| 候选 | URL | 许可 | 维护证据 | 精确源码 / endpoint | 决策 | 风险 |
|---|---|---|---|---|---|---|
| GitHub Search REST API | https://docs.github.com/en/rest/search/search | 官方 API，不适用仓库许可；文档版权归 GitHub | 页面标注当时最新 API version 为 `2026-03-10`；搜索限流为未认证 10 req/min、认证 30 req/min，代码搜索 10 req/min | `GET /search/repositories`、`GET /search/issues`、`GET /search/code`；`text_matches` 通过 `Accept: application/vnd.github.text-match+json` 获取 | **reimplement**：用 Node `fetch` 直接实现三个 endpoint 与响应归一化 | 搜索可能返回 `incomplete_results`；未认证/认证限流不同；代码搜索要求 token；查询语法与排序由 GitHub 控制 |
| github/github-mcp-server | https://github.com/github/github-mcp-server | MIT（仓库页面明确标注） | 34.9k stars、1,236 commits；`main` 最新提交日期 2026-11-27（`1a3b6a7`） | `pkg/github/search.go` 的 `SearchRepositories`、`SearchCode`；分别调用 go-github 的 `client.Search.Repositories` / `client.Search.Code`，并保留 `total_count`、`incomplete_results`、`text_matches` | **adapt**：借鉴“薄 API 客户端 + 明确输出投影 + 不静默吞错”的结构；不复制 Go/MCP 代码 | 依赖 MCP SDK、go-github 与完整工具框架，对当前 TypeScript provider 过重；代码搜索与仓库搜索的错误/限流语义需自行保留 |
| google/go-github | https://github.com/google/go-github | BSD-3-Clause（仓库页面明确标注） | 11.4k stars、3,129 commits；`master` 最新提交日期 2026-11-30（`5175b68`） | `github/search.go` 的 `(*SearchService).Repositories`、`.Issues`、`.Code` 与私有 `.search`；endpoint 映射分别为 `GET /search/repositories`、`GET /search/issues`、`GET /search/code` | **reimplement**：只借鉴 endpoint 映射、查询编码与 text-match 语义，不依赖 Go 库 | 全量 GitHub client 体积和依赖树过大；库自身的 rate-limit、preview header 与分页策略不应隐式带入本地核心 |
| octokit/rest.js | https://github.com/octokit/rest.js | MIT（仓库页面明确标注） | 667 stars、3,165 commits；最近提交日期 `UNVER`（提交页响应超过本地读取上限） | `@octokit/rest` 提供 `octokit.rest.search.repos`、`issues`、`code`；本次未定位到具体生成源文件，标为 `UNVER` | **reimplement**：不增加 npm 依赖；三个 endpoint 用标准库实现更可控 | 会引入额外依赖与条件导出配置；当前需求不需要其插件、分页和认证生态 |

### 许可证与代码复用结论

- 没有复制上述任何仓库的源码。
- 运行时代码是本线按官方 REST schema 自建，零第三方依赖。
- 采用官方 endpoint 契约与 go-github/github-mcp-server 中可观察到的行为边界，不搬运 AGPL/GPL/custom-licensed 代码。

## 实现契约

- 默认 provider id：`github`；工厂：`createGithubProvider(options?)`；同时导出 `GITHUB_PROVIDER_ID` 与 `DEFAULT_GITHUB_PROVIDER_ID`。
- API 基址可由 `options.baseUrl`、`options.endpoint`、`context.config.githubBaseUrl` 或 `context.config.githubEndpoint` 覆盖，默认 `https://api.github.com`。
- 默认同时请求仓库搜索与 Issue/PR 搜索；任一路失败只产生 diagnostic，不拖垮另一路。
- token 优先级：工厂显式 `token` → `context.config.githubToken` → `process.env.GITHUB_TOKEN`。空 token 按未认证处理。
- 未认证时不请求 `/search/code`，返回 `github_code_search_skipped` info diagnostic；仓库与 Issue 搜索仍正常。
- 有 token 时追加 `/search/code`；代码结果只使用 API 返回的 `text_matches` 作为引用，不臆造文件正文。
- 所有请求共享 `context.signal`，并有独立硬超时；响应按字节流读取，超过上限立即中止。
- 请求同时声明 `application/vnd.github+json` 与 `application/vnd.github.text-match+json`，以便获取 GitHub 的 `text_matches` 引用片段。
- `filters.languages` 映射为 `language:`；`since`/`until` 对仓库使用 `pushed:`、对 Issue 使用 `updated:`；`maxAgeDays` 以 `context.now` 为基准。
- `sqlite-vec` 这类仓库名精确匹配获得排序加权，确保 mock 返回 `asg017/sqlite-vec` 时它排在通用仓库结果之前。
- 证据 id 统一由 `stableId('github', locator)` 生成；locator 分别为 `repo:<full_name>`、`issue:<canonical_url>`、`code:<canonical_url>`。URL 统一经 `canonicalUrl` 去除 hash 与跟踪参数。

## 错误与诊断

- `github_empty_query` / `github_query_too_long`：本地输入边界，不发请求。
- `github_code_search_skipped`：未认证跳过代码搜索，不是失败。
- `github_http_<status>`：上游非 2xx；metadata 保留 endpoint、status、retry-after，不保留 token。
- `github_timeout` / `github_aborted` / `github_network_error`：超时、外部取消与网络错误。
- `github_response_too_large` / `github_malformed_response`：响应体超限或 JSON/schema 不合法。
- `github_incomplete_results`：GitHub 明确返回不完整结果。
- `github_invalid_filter`：单个非法 filter 被跳过，其他 filter 继续生效。

## 验证

测试只使用本地 `node:http` mock server，不访问外网。

验收命令：

```sh
npm run build
node --test tests/providers/github.test.mjs
npm run typecheck
```

最终验收输出摘要：

- `npm run build`：exit 0。
- `node --test tests/providers/github.test.mjs`：12 tests，12 pass，0 fail，0 cancelled，0 skipped。
- `npm run typecheck`：exit 0。

## Live verification

`UNVER`：本轮没有使用真实 GitHub token，也没有把 live API 加入自动化测试。官方 schema 与限流行为通过官方文档核对；真实 token 权限、当前账户限流与 GitHub 实际排序仍需部署环境验证。
