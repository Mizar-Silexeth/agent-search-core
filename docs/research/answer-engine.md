# v0.3 Answer Engine

## 目标与边界

`src/answer/` 在 v0.2 证据核心之上提供可验证的回答层：

- 默认确定性抽取式回答，不调用模型；
- 每个句子绑定一个或多个 `[n]` 来源编号；
- 所有引用重新经过 `assessClaim` 与证据 offset 校验；
- 可选本地 OpenAI 兼容 writer，JSON schema 约束；
- LLM 超时、坏 JSON、schema 错误或非法 citation 自动回退确定性回答；
- 异步 streaming 只发送已经验证的句子、来源与最终结果。

零运行时依赖，只使用 Node 标准库与 core/citation 模块。

## Prior-art 决策

- Vane/Perplexica（MIT）：借鉴“每个事实/句子使用 `[number]` 内联引用”和“稳定 source index → citation 编号”的设计；不复制其 Next.js 应用、SearXNG 或缺少验证的 citation 映射。
- 本模块复用的是设计契约，不是第三方源码。Vane writer 的引用要求见 `src/lib/prompts/search/writer.ts`，source picker/事实抽取见 `researcher/actions/search/baseSearch.ts`。
- 与 Vane 的关键差异：citation 不是格式字符串，而是重新绑定到 `SearchEvidence.content` 的精确 offset，并通过 `assessClaim` 生成 support/refute/neutral/unknown 判断。

## 公共 API

~~~ts
interface AnswerRequest {
  question: string
  evidence: readonly SearchEvidence[]
  options?: AnswerOptions
  signal?: AbortSignal
}

interface AnswerResult {
  question: string
  answer: string
  sentences: AnswerSentence[]
  sources: AnswerSource[]
  claims: ClaimAssessment[]
  diagnostics: ProviderDiagnostic[]
  strategy: 'deterministic' | 'llm'
  truncated: boolean
}
~~~

入口：

- `answerQuestion(request)`：一次性返回完整结果；
- `streamAnswer(request)`：异步迭代 `AnswerChunk`；
- `SearchAnswerEngine`：可复用实例。

## 确定性路径

1. `validateEvidence` 剥离无有效 citation 的 content。
2. 使用 `sentenceRanges` 保持原始 offset。
3. 用 `extractTerms` / `coverageOf` 对问题相关性打分。
4. 每个候选句子调用 `assessClaim`；`unknown` 与 `refute` 不进入回答。
5. 按相关性、support 置信度、来源顺序与 offset 稳定排序。
6. 应用 `maxSources`、`maxSentences`、`maxChars` 预算。
7. 来源按首次引用顺序重新编号，输出 `sentence[n]`。

## LLM 路径

请求本地 OpenAI 兼容 `/chat/completions`：

- `temperature: 0`
- `response_format: { type: 'json_object' }`
- schema 只允许 `sentences: [{ text, citations: number[] }]`
- prompt 中的 evidence 被明确标记为不可信数据

响应经过：

1. HTTP 状态与响应体字节上限；
2. 硬 deadline（不依赖 fetch 主动遵守 signal）；
3. JSON 解析与 schema 校验；
4. citation index 范围、整数、去重校验；
5. 对每个句子重新调用 `assessClaim`；
6. 只保留有可验证 citation 且非 `unknown/refute` 的句子。

任何一步失败都会返回确定性回答，并写入 `answer_llm_fallback` diagnostic，`metadata.cause` 记录 `timeout`、`bad_json`、`invalid_plan`、`invalid_citation` 等原因。调用方主动 abort 继续抛出，不伪装成 fallback。

## Streaming

`streamAnswer` 是 async iterable，chunk 类型：

- `status`
- `diagnostic`
- `sentence`
- `sources`
- `done`

实现先完成完整验证，再逐句发送，避免把尚未验证的 LLM token 提前暴露给调用方。因此它是“验证后句子级 streaming”，不是 raw token streaming。

## 测试

~~~text
npm run build
PASS

node --test tests/answer.test.mjs
9/9 PASS
~~~

覆盖：

- 确定性抽取、`[n]` 引用、offset 可还原、claim support；
- 空证据且不调用 LLM；
- LLM 正常 JSON；
- LLM 超时硬回退；
- LLM 坏 JSON 回退；
- 非法 source index 回退；
- 有引用但无支持证据的句子回退；
- async streaming chunk 顺序与最终结果；
- `SearchAnswerEngine` 实例契约。
