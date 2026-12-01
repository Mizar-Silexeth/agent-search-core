import assert from 'node:assert/strict'
import test from 'node:test'
import { ConversationQueryPlanner } from '../dist/src/planner/conversation.js'
import { ResearchLoop } from '../dist/src/research/index.js'
import { stableId } from '../dist/src/util.js'

function context() {
  return {
    signal: new AbortController().signal,
    now: new Date(),
    requestId: 'conversation-planner-test',
    config: {},
  }
}

function evidence() {
  return {
    id: stableId('mock', 'https://example.com/qdrant'),
    provider: 'mock',
    kind: 'web',
    title: 'Qdrant hybrid search',
    url: 'https://example.com/qdrant',
    snippet: 'Qdrant hybrid search',
    content: 'Qdrant hybrid search supports filtering.',
    score: 1,
    citations: [{ quote: 'Qdrant hybrid search', start: 0, end: 20, locator: 'guide' }],
    metadata: {},
  }
}

test('conversation planner resolves English anaphora from the latest user turn', async () => {
  const planner = new ConversationQueryPlanner()
  const plan = await planner.plan({
    query: 'How does it handle filtering?',
    history: [
      { role: 'user', text: 'Tell me about Qdrant hybrid search' },
      { role: 'assistant', text: 'Qdrant combines dense and sparse retrieval.' },
    ],
  })

  assert.equal(plan.historyUsed, true)
  assert.equal(plan.historyTurnsUsed, 1)
  assert.match(plan.rewrittenQuery, /Qdrant/)
  assert.doesNotMatch(plan.rewrittenQuery, /\bit\b/i)
  assert.equal(plan.queries[0], plan.rewrittenQuery)
  assert.ok(plan.diagnostics.some(item => item.code === 'conversation_rewrite'))
})

test('conversation planner resolves Chinese anaphora without losing the topic', async () => {
  const planner = new ConversationQueryPlanner()
  const plan = await planner.plan({
    query: '它支持哪些过滤器？',
    history: [{ role: 'user', text: '介绍一下 LanceDB 的混合检索' }],
  })

  assert.equal(plan.historyUsed, true)
  assert.match(plan.rewrittenQuery, /LanceDB/)
  assert.match(plan.rewrittenQuery, /混合检索/)
  assert.doesNotMatch(plan.rewrittenQuery, /它/)
  assert.equal(plan.queries[0], plan.rewrittenQuery)
})

test('conversation planner carries topic into generic follow-up questions', async () => {
  const planner = new ConversationQueryPlanner()
  const plan = await planner.plan({
    query: 'What about latency?',
    history: [{ role: 'user', text: 'Compare bm25s and Tantivy' }],
  })

  assert.equal(plan.historyUsed, true)
  assert.match(plan.rewrittenQuery, /bm25s/)
  assert.match(plan.rewrittenQuery, /Tantivy/)
  assert.match(plan.rewrittenQuery, /latency/)
})

test('conversation planner leaves the query unchanged when history is empty', async () => {
  const planner = new ConversationQueryPlanner()
  const plan = await planner.plan({ query: 'What is hybrid retrieval?', history: [] })

  assert.equal(plan.historyUsed, false)
  assert.equal(plan.rewrittenQuery, 'What is hybrid retrieval?')
  assert.equal(plan.topic, undefined)
  assert.ok(plan.diagnostics.every(item => item.code !== 'conversation_rewrite'))
})

test('conversation planner falls back to deterministic rewrite when the local LLM times out', async () => {
  const planner = new ConversationQueryPlanner({
    llm: {
      url: 'http://localhost:1234/v1/chat/completions',
      model: 'mock-planner',
      timeoutMs: 20,
      fetchImpl: async () => new Promise(() => {}),
    },
  })
  const plan = await planner.plan({
    query: 'What about latency?',
    history: [{ role: 'user', text: 'Tell me about Qdrant hybrid search' }],
  })

  assert.equal(plan.strategy, 'deterministic')
  assert.equal(plan.historyUsed, true)
  assert.match(plan.rewrittenQuery, /Qdrant/)
  assert.ok(plan.diagnostics.some(item => item.code === 'planner_llm_timeout'))
})

test('conversation planner integrates with ResearchLoop and retrieves the rewritten query', async () => {
  const planner = new ConversationQueryPlanner()
  let retrievedQuery
  const retriever = {
    async retrieve(query) {
      retrievedQuery = query.text
      return { items: [evidence()], diagnostics: [] }
    },
  }
  const loop = new ResearchLoop(
    planner.forResearch([{ role: 'user', text: 'Tell me about Qdrant hybrid search' }]),
    retriever,
    { maxRounds: 1, targetCoverage: 1 },
  )

  const result = await loop.run({ text: 'it' }, context())

  assert.match(retrievedQuery, /Qdrant/)
  assert.equal(result.stopReason, 'coverage_target')
  assert.equal(result.items.length, 1)
  assert.equal(result.items[0].title, 'Qdrant hybrid search')
})
