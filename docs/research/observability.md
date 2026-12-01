# Lightweight observability

## 1. 目标

`src/observability/` 提供一个零运行时依赖、可注入 clock、内存有界的轻量指标采集器：

- 请求计数；
- p50 / p95 / p99 延迟；
- citation precision / coverage；
- provider failure / timeout / zero-result rate；
- answer success rate；
- snapshot / reset；
- 可选 trailing window 与最大样本数。

本轮只新增 observability 模块、测试与本文档；未修改 CLI、server、benchmark 或 provider。

## 2. Prior-art 与决策

| 候选 | License | 维护 / 体量 | 可借鉴点 | 风险 | 结论 |
|---|---|---|---|---|---|
| [OpenTelemetry JS](https://github.com/open-telemetry/opentelemetry-js) | Apache-2.0 | 活跃；完整 SDK/exporter 体系较大 | Counter、Histogram、Snapshot 语义 | 对当前纯内存指标而言依赖过重 | 不依赖，只参考指标模型 |
| [prom-client](https://www.npmjs.com/package/prom-client) | Apache-2.0 | v15.1.3；依赖 `tdigest` 与 `@opentelemetry/api` | Counter/Histogram、percentile 输出 | 引入 exporter 与传递依赖，超出需求 | 不依赖 |
| 本项目 `scripts/benchmark-v3.mjs` | MIT | 仓库内、零依赖 | Recall/nDCG/citation/latency 纯函数 | 与请求级采集语义不同 | 参考并重写为独立 collector |

**决策：reimplement。** 当前只需要进程内聚合计数与快照，不需要 Prometheus exporter、OpenTelemetry SDK、直方图桶或网络上报；自建约 200 行纯函数更可控、零依赖、易测试。未复制上述任何项目源码。

## 3. API

```ts
import { createObservability } from './src/observability/index.js'

const observability = createObservability({
  clock: () => Date.now(),
  windowMs: 60 * 60 * 1_000,
  maxSamples: 10_000,
})

observability.record({
  durationMs: 42,
  items,
  providerCalls: 3,
  providerFailures: 1,
  providerTimeouts: 0,
  answerSuccess: true,
})

const snapshot = observability.snapshot()
observability.reset()
```

### 记录字段

| 字段 | 含义 |
|---|---|
| `durationMs` | 请求端到端耗时，必须有限且非负 |
| `items` | 可选 evidence；用于计算 citation 指标 |
| `providerCalls` | provider 调用总数 |
| `providerFailures` | provider 失败数，不能超过 calls |
| `providerTimeouts` | provider 超时数，不能超过 calls |
| `zeroResult` | 是否零结果；提供 items 时默认 `items.length === 0` |
| `answerSuccess` | 调用方定义的回答成功布尔值 |

非法计数、负延迟、非有限 clock 会直接抛错，不静默吞掉。

## 4. 快照指标

### Request 与 latency

- `requests`：当前窗口内样本数；
- `p50Ms/p95Ms/p99Ms`：nearest-index 百分位，索引为 `round((n-1) * p)`；
- 两个样本 `[20,30]` 的 p50 为 30，避免偶数样本下取较小中位数造成的边界歧义；
- 无样本时为 `null`。

### Citation

- `precision = valid citations / total citations`；
- `coverage = evidence with at least one valid citation / evidence total`；
- quote 非空；
- 无 offset 时 quote 必须原样出现在 content；
- 有 offset 时必须是整数、范围合法，且 `content.slice(start,end) === quote`；
- 分母为 0 时比率为 `null`。

### Provider reliability

- `failureRate = providerFailures / providerCalls`；
- `timeoutRate = providerTimeouts / providerCalls`；
- `zeroResultRate = zero-result samples / samples with zeroResult evaluated`；
- calls 或 evaluated 为 0 时比率为 `null`。

### Answer success

- `successRate = answerSuccess=true samples / samples with answerSuccess evaluated`；
- 未提供 answerSuccess 的样本不进入分母；
- 无 evaluated 样本时为 `null`。

## 5. Clock、window 与内存边界

- `clock` 默认 `Date.now`，测试可注入确定性时钟；
- `windowMs` 设置后，snapshot 只统计 `timestamp >= now - windowMs` 的样本；
- `maxSamples` 默认 10,000，超出后丢弃最旧样本；
- `reset()` 清空全部样本；
- snapshot 返回新对象，不暴露内部数组。

## 6. 隐私

collector 不保存 query 文本、URL、标题、snippet 或正文；`items` 只在 `record()` 内同步计算 citation 计数，随后丢弃。快照只包含聚合数字，适合公开状态页与内部仪表盘。

## 7. 集成边界

本轮未把 collector 接入 CLI/server，避免扩大改动面。后续接入点：

- `createHttpServer()` 请求结束时记录 duration/status/provider counts；
- answer 端点记录 citation items 与 answerSuccess；
- demo/benchmark 仪表盘读取 snapshot；
- 多进程部署仍需由反向代理或外部指标系统聚合。

## 8. 验证

```text
npm run build                         PASS
node --test tests/observability.test.mjs 8/8 PASS
npm run typecheck                     PASS
npm test                              271/271 PASS
```

测试覆盖空快照、百分位边界、引用精度/覆盖、provider 失败/超时/零结果、answer success、clock 注入、trailing window、maxSamples 淘汰、reset 与非法输入。
