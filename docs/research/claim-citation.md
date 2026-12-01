# Claim citation 支持度判断

> 模块：`src/citation/`  
> 契约：`docs/02-v2架构与契约.md` 的 `ClaimSupport`  
> 默认策略：零运行时依赖、确定性、可解释 heuristic；可选本地 NLI HTTP。

## 1. 目标与不变式

输入一条 claim 与候选 `SearchEvidence`，输出：

- `support`：证据蕴含 claim；
- `refute`：证据与 claim 矛盾；
- `neutral`：证据相关，但不足以支持或反驳；
- `unknown`：没有可验证证据，或证据无法绑定到 claim。

不变式：

1. 每个 `support / refute / neutral` 判断必须绑定至少一个 `evidenceId` 和一条可验证 citation。
2. citation 的 `quote` 必须逐字出现在所选 evidence 的 `content` 中。
3. 带 `start/end` 时必须满足 `content.slice(start, end) === quote`；无偏移时由模块回填真实偏移。
4. 每条输出 citation 都有 `locator`；缺失时使用 evidence title、URL 或稳定 ID 生成可读定位。
5. 空证据、无有效 citation、全部 citation 不相关，一律 `unknown + confidence 0`。
6. NLI 超时、网络失败、响应非法、模型 quote 不可验证时，必须回退 heuristic，不能凭空产生 confident 判断。

## 2. Prior-art 与许可闸门

| 候选 | 许可 | 维护快照 | 可借鉴点 | 风险 | 结论 |
|---|---|---|---|---|---|
| [huggingface/transformers](https://github.com/huggingface/transformers) | Apache-2.0 | 2026-12-01 活跃，169k star | NLI pipeline、entailment/contradiction 语义 | Python、模型权重、依赖重 | 不 depend；只参考协议语义 |
| [huggingface/transformers.js](https://github.com/huggingface/transformers.js) | Apache-2.0 | 2026-11-30 活跃，16k star | 在 Node 中运行本地 NLI | 运行时和模型体积大，违反零运行时依赖起步策略 | 不 depend；由可选 HTTP 端点承载 |
| [upstash/context7](https://github.com/upstash/context7) | MIT | 2026-12-01 活跃，65k star | 空匹配成功、上游失败才 `isError` | 文档检索而非通用 claim 核验 | adapt 语义，不复制代码 |
| [brave/brave-search-mcp-server](https://github.com/brave/brave-search-mcp-server) | MIT | 2026-11-25 活跃，1.6k star | grounding snippets + sources 的证据结构 | 托管服务，空结果语义偏激进 | adapt 证据结构，不复制代码 |

**决策：reimplement。** 没有直接复制任何第三方代码。原因是现有 NLI 运行时都过重，而本项目要求零运行时依赖、本地 HTTP 可选接入、citation 必须与现有 `validateEvidence` 共享同一套偏移不变量。

## 3. 公开 API

```ts
import { assessClaim } from './citation/index.js'

const result = await assessClaim({
  claim: 'SQLite vec provides vector search',
  evidence: candidateEvidence,
  options: {
    maxEvidence: 8,
    maxCitations: 3,
    minRelevance: 0.2,
    nli: {
      endpoint: 'http://127.0.0.1:8001/nli',
      timeoutMs: 1500,
      minConfidence: 0.55,
      maxCandidates: 5,
      headers: { authorization: 'Bearer local' },
    },
  },
  signal,
})
```

返回 `ClaimAssessment`，它是冻结 `ClaimSupport` 的可解释超集：

```ts
interface ClaimAssessment extends ClaimSupport {
  citations: ClaimCitation[] // start/end/locator 必有
  reasons: string[]
  diagnostics: ClaimDiagnostic[]
}
```

## 4. Heuristic 判定

### 4.1 证据预处理

每条 evidence 先过共享 `validateEvidence`：

- 无 content 的 citation-only 记录不可用；
- 非法 offset 被剥离；
- content 失去全部合法 citation 时整体不可用；
- 只有剩余 citation 能在 content 中逐字还原，才进入 claim 判定。

### 4.2 词项与覆盖度

- 拉丁词保留版本号、错误码、标识符；
- CJK 连续段生成短整段与 2-gram，避免中文无空格时覆盖率失真；
- 去停用词，最多 64 个词项；
- 覆盖率 = 命中 claim 词项数 / claim 词项总数。

### 4.3 标签规则

| 条件 | 标签 | 置信度策略 |
|---|---|---|
| 覆盖率 ≥ 0.75，无矛盾信号 | `support` | 0.55 + 覆盖率奖励 + 小幅 quote 具体度奖励 |
| 否定极性不一致 | `refute` | 0.55 + 覆盖率奖励 |
| claim 与 quote 的数字/版本完全冲突 | `refute` | 0.55 + 覆盖率奖励 + 数字冲突奖励 |
| quote 含明确 refute/disprove/incorrect 等反驳线索 | `refute` | 0.55 + 覆盖率奖励 |
| 覆盖率 > 0 但 < 0.75 | `neutral` | 上限 0.49 |
| 无可验证且相关的 citation | `unknown` | 0 |

多条证据聚合：

- 强 support 与强 refute 相差 ≤ 0.1 时，返回 `neutral`，避免选择性引用；
- 否则取更强的一方；
- 多条独立 evidence 支持同一标签时，置信度小幅提升，但封顶 0.98；
- 最终 citations 只保留实际参与判断的条目，默认最多 3 条。

### 4.4 Quote 聚焦与偏移

- 已有 citation 保留原 locator；缺失时回退 title/URL/evidence ID。
- 无 offset 的 citation 会在 content 中寻找全部精确出现位置，选择 claim 覆盖率最高的位置。
- 超过 600 字符的 citation 聚焦到最相关的句子或词项窗口，并平移回原始 content 偏移。
- 如果原始 citation 不相关，但同一 content 中有相关句子，则从 content 生成新的可验证 quote；不会跨 evidence 拼接。

## 5. 可选本地 NLI HTTP

### 5.1 请求

```json
{
  "claim": "SQLite vec provides vector search",
  "candidates": [
    {
      "id": "e1:0:34",
      "evidenceId": "e1",
      "premise": "SQLite vec provides vector search",
      "locator": "README"
    }
  ]
}
```

### 5.2 响应

```json
{
  "results": [
    {
      "id": "e1:0:34",
      "evidenceId": "e1",
      "label": "entailment",
      "confidence": 0.93,
      "quote": "SQLite vec provides vector search",
      "locator": "README"
    }
  ]
}
```

标签别名：

- `support / entailment / entailed` → `support`
- `refute / contradiction / contradicted` → `refute`
- `neutral` → `neutral`
- `unknown` → 忽略

### 5.3 安全与回退

- endpoint 只能来自运营者配置，不能由 claim 或 evidence URL 推导；
- 只允许 HTTP/HTTPS，拒绝 URL 内嵌凭据；
- 默认 1.5 秒超时，外部 `AbortSignal` 同时生效；
- 模型返回的 quote 必须能在对应 evidence content 中逐字找到；找不到时改用 heuristic citation，并记录 `nli_quote_invalid`；
- 以下情况全部回退 heuristic：配置非法、超时、网络错误、非 2xx、空结果、标签非法、置信度低于阈值、预测无法绑定 evidence；
- NLI 成功时 `method: "nli"`；回退时 `method: "heuristic"`，diagnostics 保留失败原因。

## 6. 测试覆盖

`tests/citation.test.mjs` 覆盖：

1. `support` 正常路径与 evidence/citation 绑定；
2. `refute` 否定极性冲突；
3. `neutral` 相关但覆盖不足；
4. 空证据 `unknown + confidence 0`；
5. 无 offset citation 回填真实偏移；
6. 非法 offset 被剥离且不能产生置信度；
7. support/refute 冲突时返回 `neutral`；
8. NLI 超时回退 heuristic；
9. NLI 成功并重新验证模型 quote；
10. NLI quote 不可验证时替换为 heuristic citation；
11. 无证据时不调用 NLI。

## 7. 验证记录

- `npx tsc --noEmit --strict --noUncheckedIndexedAccess --exactOptionalPropertyTypes --target ES2023 --module NodeNext --moduleResolution NodeNext --lib ES2023,DOM --types node --skipLibCheck src/citation/index.ts`：PASS。
- `node --test tests/citation.test.mjs`：11/11 PASS。
- `npm test`：116/116 PASS，但当前脚本 glob `tests/**/*.test.mjs` 不包含根目录的 `tests/citation.test.mjs` 与 `tests/core.test.mjs`。
- 显式运行 `node --test tests/*.test.mjs tests/**/*.test.mjs`：148 tests，144 PASS、4 FAIL；失败均在既有/并行模块：
  - `tests/core.test.mjs`：provider 顺序断言、字符预算边界；
  - `tests/index.test.mjs`：SQLite foreign key、cosine 结果缺失。
- `npm run build` 与 `npm run typecheck` 当前被其他并行模块阻塞：
  - `src/cli.ts`：`IncomingMessage.abortSignal` 与 exact optional 参数；
  - `src/crawler/frontier.ts`：SQLite 行类型转换；
  - `src/planner/llm.ts`：布尔比较；
  - `src/retrieval/*`：generic/readonly 类型错误。
- 本模块自身没有出现在上述 build/typecheck 错误中。

## 8. 已知限制

- Heuristic 是保守的词面/否定/数字规则，不理解复杂常识、因果、时间关系和隐含矛盾。
- NLI 质量取决于本地模型；本模块只负责协议、阈值、引用验证和回退，不训练模型。
- 默认不把 snippet-only evidence 当证据，因为无法验证 quote；这会降低召回，但保证不出现无证据 confident。
- citation locator 的自动回退是定位信息，不是来源内容；不会用它伪造原文。
