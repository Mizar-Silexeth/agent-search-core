# STATE

## 当前目标

v0.3：对标第一梯队 Agent 搜索/回答项目，迁移高价值能力，做合法行为级逆向与干净室实现，完成产品化与 star 分发。

## 已交付基线

- v0.2.0 已发布：https://github.com/Mizar-Silexeth/agent-search-core/releases/tag/v0.2.0
- v0.3.1 已发布：https://github.com/Mizar-Silexeth/agent-search-core/releases/tag/v0.3.1
- v0.3.2 已发布：https://github.com/Mizar-Silexeth/agent-search-core/releases/tag/v0.3.2
- v0.3.4 已发布：https://github.com/Mizar-Silexeth/agent-search-core/releases/tag/v0.3.4
- v0.3 工作树当前：280/280 Node 单测、9/9 Python 单测；build/typecheck PASS；offline eval 8/8；benchmark self-test PASS。
- 全站 web_search/web_fetch 真实调用复核：SearXNG 重启清除 suspended 状态后，Apple Time Machine `site:` 查询与 MacBook 查询均返回真实来源；`web_fetch https://example.com` 返回 200。
- Homebrew 公式 audit/style PASS；实际 install 仍被本机 `sandbox-exec` 策略阻断，保持 UNVER。
- npm 发布清单已写入 `docs/launch/npm-publication.md`；实际发布仍缺登录凭据。
- 官方 MCP SDK 互操作 PASS。
- DSH 真实安装链与 GUI 安装 PASS。
- 带 Bearer 鉴权的托管服务已上线。

## v0.3 工作线

| 工作线 | 状态 | Owner | Task |
|---|---|---|---|
| Star 策略与分发 | pass | search-prior-art-scout | task-21；`star-strategy.md` |
| 技术差距与可迁移能力 | pass | bench-ai-search | task-22；`v0.3-gap.md` |
| 封闭产品行为级逆向规格 | pass | bench-agent-search | task-23；`closed-source-behavior.md` |
| 公开 benchmark 与消融计划 | pass | bench-current-gap | task-24；`v0.3-benchmark-plan.md` |
| 实现与产品化 | in_progress | lead + 老代理 | task-25..33 |
| Answer Engine | pass | search-stack-auditor | task-25；9/9 |
| 会话感知规划 | pass | bench-retrieval | task-26；6/6 |
| 公开 Demo UI | pass | agent-4 | task-27；10/10 |
| 公开 Benchmark 实现 | pass | bench-current-gap | task-28；self-test/replay PASS |
| 可选浏览器渲染 | pass | agent-7 | task-30；crawler 19/19 |
| Semantic-layer cache | pass | agent-8 | task-31；12/12 |
| MCP Research 修复 | pass | bench-ai-search | task-29；MCP 8/8 |
| Demo Answer 集成 | pass | agent-4 | task-32；demo 15/15 |
| Observability | pass | bench-current-gap | task-33；8/8，已接入 `/api/metrics` |
| GitHub Pages 落地页 | pass | agent-4 | task-34；Pages built，全部资产 200 |
| Benchmark Leaderboard | pass | bench-current-gap | task-35；4/4，5 runs 渲染 |
| Python MCP SDK | pass | bench-agent-search | task-36；9/9，真实 MCP smoke |
| 版本一致性守卫 | pass | lead | npm/server/demo/MCP/citation/Python 全对齐 |

## 分发状态

- GitHub v0.3.0 release 已发布，CI success。
- 公开 demo 与 `/api/metrics` 已上线并验证。
- README 已加入 search/answer 截图。
- GitHub Pages 已启用：https://mizar-silexeth.github.io/agent-search-core/ ，并设为仓库 homepage。
- Benchmark leaderboard 已生成并提交。
- GitHub topics、homepage、Discussions 已启用；已创建 announcement、feedback、roadmap 与 v0.3.4 release discussion。
- CONTRIBUTING、SECURITY、CODE_OF_CONDUCT、issue forms、PR template 已加入。
- `agent-search` npm bin、MCP Registry manifest、examples、npm publish workflow 已加入。
- 直接 GitHub `npx` 安装已验证：`npx -y github:Mizar-Silexeth/agent-search-core#v0.3.2 --help`。
- Homebrew tap 已发布；`brew audit --strict` 与 `brew style` PASS，实际 install 受本机 `sandbox-exec` 策略阻断，标为 UNVER。
- HN/Reddit/X launch 文案已准备，尚未代表主人发布。
- 已提交 TensorBlock MCP directory PR：https://github.com/TensorBlock/awesome-mcp-servers/pull/7604 。
- 已合并进入 Sagargupta16/awesome-mcp-servers：https://github.com/Sagargupta16/awesome-mcp-servers/pull/667 。
- npm 发布仍等待主人登录。

## 约束

- 核心自建或 MIT/Apache-2.0/BSD；AGPL/GPL 不进入核心。
- 封闭产品只做公开行为/协议级逆向与干净室重实现，不复制专有源码、不绕过访问控制、不调用付费 API。
- 不重启 DSH Host，不打扰其他 agent；需要运行时验证使用隔离 profile/进程。
- 每个新增层必须做消融，默认 off 直到证明增益。

## 下一步

1. 添加 `NPM_TOKEN` 或本地登录，发布 `agent-search-core@0.3.2`。
2. 审核并发布 HN/Reddit/X launch 文案。
3. 根据 Discussions 外部反馈继续迭代。
