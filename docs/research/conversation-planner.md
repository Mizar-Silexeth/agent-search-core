# Conversation-aware Query Planner（v0.3）

- 日期：2026-12-01
- 实现：`src/planner/conversation.ts`
- 测试：`tests/conversation-planner.test.mjs`
- 约束：零运行时依赖；只使用项目内部模块与 Node 标准库

## 1. 目标

把孤立查询转换为可独立检索的 standalone query：

- 英文指代：`it / its / they / them / this / that / these / those`；
- 中文指代：`它 / 其 / 这个 / 那个 / 上述 / 前述 / 它们 / 他们 / 她们`；
- 主题承接：`What about latency?`、`那性能呢？`；
- 可选本地 LLM 在 rewrite 后做查询扩展；
- LLM 超时或不可用时回退确定性规划；
- 通过 `forResearch(history)` 直接接入 `ResearchLoop`。

## 2. 数据结构

```ts
interface ConversationTurn {
  role: 'user' | 'assistant' | 'system'
  text: string
  timestamp?: string
  metadata?: Readonly<Record<string, unknown>>
}

interface ConversationPlan extends QueryPlan {
  originalQuery: string
  rewrittenQuery: string
  historyUsed: boolean
  historyTurnsUsed: number
  topic?: string
}
```

`ConversationPlan` 保留冻结 `QueryPlan` 的 `queries / kinds / filters / strategy / diagnostics`，额外记录 rewrite 审计信息。

## 3. 确定性 rewrite

### 3.1 主题提取

只从最近一条非空 user turn 提取主题：

1. 引号短语与反引号代码片段；
2. 英文标识符、版本号、缩写；
3. 中文连续段，去除“介绍一下 / 请问 / 的”等 filler；
4. 去重后最多取 4 个候选，拼接为 topic；
5. 无候选时退回清洗后的 user turn 文本，最多 120 字符。

示例：

| 历史 user turn | topic |
|---|---|
| `Tell me about Qdrant hybrid search` | `Qdrant hybrid search` |
| `介绍一下 LanceDB 的混合检索` | `LanceDB 混合检索` |
| `Compare bm25s and Tantivy` | `bm25s Tantivy` |

### 3.2 指代替换

- 英文：`How does it handle filtering?` → `How does Qdrant hybrid search handle filtering?`
- 中文：`它支持哪些过滤器？` → `LanceDB 混合检索支持哪些过滤器？`
- 通用承接：`What about latency?` → `bm25s Tantivy latency`
- 中文通用承接：`那性能呢？` → `bm25s Tantivy 性能呢？`

如果当前 query 已包含 topic，则不重复注入主题。

### 3.3 历史边界

- 默认最多保留 20 条历史；
- 每条历史最多读取 2,000 字符；
- 超出限制产生 `conversation_history_truncated` diagnostic；
- 空历史不改写 query，`historyUsed=false`；
- rewrite 成功产生 `conversation_rewrite` diagnostic，记录 original、rewritten 与 topic。

## 4. 可选本地 LLM

构造参数：

```ts
new ConversationQueryPlanner({
  deterministic: { maxQueries: 4 },
  llm: {
    url: 'http://localhost:1234/v1',
    model: 'local-planner',
    timeoutMs: 15000,
    fetchImpl: optionalMock,
  },
})
```

流程：

1. 先做确定性 follow-up rewrite；
2. 把 rewritten standalone query 交给现有 `OpenAICompatibleQueryPlanner`；
3. LLM 成功时 `strategy='llm'`，queries 由 LLM 扩展；
4. LLM 超时、坏 JSON、HTTP 错误或 schema 错误时，沿用确定性 rewrite 与 deterministic plan；
5. LLM 硬 deadline 继承 planner 的 `Promise.race` 实现，`fetchImpl` 不遵守 AbortSignal 也能按时回退。

## 5. ResearchLoop 集成

```ts
const conversationPlanner = new ConversationQueryPlanner()
const researchPlanner = conversationPlanner.forResearch(history)
const loop = new ResearchLoop(researchPlanner, retriever, options)
```

`forResearch(history)`：

- 把 `ResearchPlanInput.query` 转换为 `ConversationPlannerInput`；
- 保留 `kinds / filters / locale`；
- 传递 `context.signal`；
- 返回结构兼容的 `ResearchPlan`；
- 不修改 `src/research/**`，research core 仍只认 `SearchEvidence`。

## 6. 测试证据

```bash
npm run build
npm run typecheck
node --test tests/conversation-planner.test.mjs
```

结果：**6/6 PASS**。全量 `npm test` **219/219 PASS**，`npm run build` 与 `npm run typecheck` 均通过。

覆盖：

1. 英文指代；
2. 中文指代；
3. 主题承接；
4. 空历史；
5. LLM 超时回退；
6. ResearchLoop 集成并实际检索 rewritten query。

## 7. 已知限制

1. 主题提取是确定性启发式，不理解复杂共指、省略与跨两轮以上的间接指代。
2. 只从最近一条 user turn 取主题；需要更长上下文语义时应启用 LLM 或注入更完整的 conversation summary。
3. rewrite 可能把普通查询中的 `this / that` 误判为指代；当前通过“topic 已出现则不改写”和“仅在有历史时启用”降低风险。
4. 中文 `其` 使用负向前后查找避免误替换“其他”，但复杂语法仍可能误判。
5. 本模块不保存历史、不访问网络；历史由调用方显式提供，LLM endpoint 也由 operator 配置。

## 8. 结论

**PASS**。

Conversation-aware planner 在零运行时依赖下完成英文/中文指代、主题承接、LLM 回退与 ResearchLoop 集成；所有改写都保留 original query 与 diagnostic，便于实验审计。
