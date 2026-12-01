# CLI serve 托管与部署

## 1. 默认安全边界

`agent-search serve` 默认只绑定 `127.0.0.1`，不会暴露到局域网或公网。

| 项目 | 默认值 |
|---|---|
| 监听地址 | `127.0.0.1` |
| 端口 | `0`（随机端口；部署脚本默认 8787） |
| API token | 可选；读取 `--api-token` 或 `AGENT_SEARCH_API_TOKEN` |
| 请求体上限 | 1,000,000 bytes |
| 限流 | 每客户端 IP 60 次 / 60 秒 |
| `/health` | 公开，不计入限流 |
| `/search`、`/crawl`、`/research`、`/eval`、`/crawl/status` | 配置 token 后全部要求 Bearer 鉴权 |

绑定非回环地址时必须配置 token，否则 CLI 直接拒绝启动。

## 2. 本地启动

```bash
export AGENT_SEARCH_API_TOKEN='replace-with-a-long-random-token'
node dist/src/cli.js serve --host 127.0.0.1 --port 8787
```

也可以显式传 token：

```bash
node dist/src/cli.js serve --host 127.0.0.1 --port 8787 --api-token 'replace-with-a-long-random-token'
```

健康检查：

```bash
curl http://127.0.0.1:8787/health
```

未授权搜索：

```bash
curl -i http://127.0.0.1:8787/search \
  -H 'content-type: application/json' \
  -d '{"query":"local search"}'
```

返回 `401` 与 `WWW-Authenticate: Bearer`。

授权搜索：

```bash
curl http://127.0.0.1:8787/search \
  -H "authorization: Bearer $AGENT_SEARCH_API_TOKEN" \
  -H 'content-type: application/json' \
  -d '{"query":"local search","limit":5}'
```

## 3. 请求体与限流

- 请求体超过 1MB 返回 `413`。
- 同一客户端 IP 超过默认 60 次/分钟返回 `429`，并带 `Retry-After`。
- `/health` 始终公开且不限流，适合 launchd/探针使用。
- 限流是进程内固定窗口实现，轻量、无外部依赖；多实例部署需要由反向代理统一限流。

## 4. launchd 部署

部署文件：

- `deploy/launchd/com.local.agent-search.plist.template`
- `deploy/start.sh`
- `deploy/stop.sh`
- `deploy/cloudflared.sh`

也可以把 token 存入 macOS Keychain（推荐）：

```bash
security add-generic-password -a "$USER" -s agent-search-core-api-token -w "$AGENT_SEARCH_API_TOKEN" -U
```

`deploy/start.sh` 会按 `AGENT_SEARCH_API_TOKEN` → Keychain → token 文件的顺序读取。

启动：

```bash
PORT=8787 ./deploy/start.sh
```

脚本会：

1. 读取 `AGENT_SEARCH_API_TOKEN` 或 token 文件；
2. 渲染 launchd plist 到 `~/Library/LaunchAgents/com.local.agent-search.plist`；
3. 将 plist 权限设为 `600`；
4. `bootstrap` 并 `kickstart` 服务；
5. 把 stdout/stderr 写入 `~/Library/Logs/agent-search/`。

停止：

```bash
./deploy/stop.sh
```

若宿主策略阻止 `launchctl bootstrap`，脚本会自动回退到 `nohup` 后台进程，并用 `~/Library/Logs/agent-search/server.pid` 记录 PID；`deploy/stop.sh` 会同时清理该进程。

停止脚本也会停止 cloudflared quick tunnel，并保留 plist 与日志便于排查。

## 5. cloudflared quick tunnel

本机已安装 `cloudflared`（确保它在 `PATH` 中）。quick tunnel 不需要账号或凭据。

启动服务与隧道：

```bash
PORT=8787 ./deploy/start.sh --tunnel
```

单独管理隧道：

```bash
PORT=8787 ./deploy/cloudflared.sh start
PORT=8787 ./deploy/cloudflared.sh status
PORT=8787 ./deploy/cloudflared.sh stop
```

公网 URL 由 cloudflared 输出到用户日志目录；具体路径由启动脚本打印。

Quick tunnel 是临时公网入口，URL 会变化，不适合作为长期生产域名。token 鉴权仍然必需；不要因为走了隧道就关闭 Bearer 鉴权。

## 6. 安全说明

- token 不会打印到启动日志或 HTTP 响应中。
- launchd plist 中含 token，因此必须保持 `600` 权限，并避免提交到 Git。
- 默认绑定回环；只有显式 `--host` 且提供 token 时才允许非回环监听。
- 正文富化、crawl、research 等重操作同样受鉴权与限流保护。
- 简单限流按进程内存计数，重启会清零；公网生产环境应在 cloudflared/反向代理层再配置持久限流。
- 建议使用长随机 token，并定期轮换；轮换后重启 launchd 服务。

## 7. 验证

```bash
npm run build
npm test
npm run typecheck
curl http://127.0.0.1:8787/health
curl -i http://127.0.0.1:8787/search \
  -H 'content-type: application/json' \
  -d '{"query":"probe"}'
```

预期：健康检查 `200`；未授权搜索 `401`；授权搜索 `200`；超限请求 `429`；超大请求体 `413`。

本轮实测：

```text
npm run build                 PASS
npm test                      213/213 PASS
npm run typecheck             PASS
plutil -lint plist template   PASS
bash -n deploy scripts        PASS
cloudflared --version         2026.11.2
local /health                 200 {"ok":true}
local /search without token  401 {"error":"unauthorized"}
local /search with token     200
```

公网 quick tunnel 已启动并验证：

```text
public URL: https://nuke-understood-waterproof-rear.trycloudflare.com
GET /health                  200 {"ok":true}
POST /search without token   401 {"error":"unauthorized"}
POST /search with token      200
```

该 URL 是临时 quick tunnel，重启后会变化；token 从 macOS Keychain 的 `agent-search-core-api-token` 读取。
