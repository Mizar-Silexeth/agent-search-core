import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DeterministicQueryPlanner,
  OpenAICompatibleQueryPlanner,
} from '../dist/src/planner/index.js'

function jsonResponse(content) {
  return new Response(JSON.stringify({
    choices: [{ message: { content } }],
  }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

test('deterministic planner cleans queries, expands phrases, and preserves explicit filters', async () => {
  const planner = new DeterministicQueryPlanner({ maxQueries: 4 })
  const plan = await planner.plan({
    text: '  What is “BM25”?\nHow to tune BM25?  ',
    kinds: ['docs'],
    filters: { languages: ['en'], includeContent: true },
  })

  assert.equal(plan.strategy, 'deterministic')
  assert.ok(plan.queries.length >= 2)
  assert.ok(plan.queries.every(query => query === query.trim()))
  assert.ok(plan.queries.some(query => query.includes('BM25')))
  assert.deepEqual(plan.kinds, ['docs'])
  assert.deepEqual(plan.filters.languages, ['en'])
  assert.equal(plan.filters.includeContent, true)
  assert.ok(plan.diagnostics.some(item => item.code === 'planner_deterministic'))
})

test('deterministic planner extracts site domains and infers kinds', async () => {
  const planner = new DeterministicQueryPlanner()
  const plan = await planner.plan({ text: 'site:example.com SQLite FTS5 documentation' })

  assert.deepEqual(plan.filters.domains, ['example.com'])
  assert.ok(plan.kinds.includes('docs'))
  assert.ok(plan.queries.every(query => !query.includes('site:')))
})

test('deterministic planner reports empty normalized input', async () => {
  const planner = new DeterministicQueryPlanner()
  const plan = await planner.plan({ text: '   \n\t ' })

  assert.deepEqual(plan.queries, [])
  assert.deepEqual(plan.kinds, ['web'])
  assert.ok(plan.diagnostics.some(item => item.code === 'planner_empty_query'))
})

test('OpenAI-compatible planner accepts valid JSON and keeps the original query first', async () => {
  let request
  const planner = new OpenAICompatibleQueryPlanner({
    url: 'http://localhost:1234/v1',
    model: 'mock-planner',
    fetchImpl: async (url, init) => {
      request = { url, body: JSON.parse(init.body) }
      return jsonResponse(JSON.stringify({
        queries: ['BM25 tuning', 'SQLite FTS5 BM25'],
        kinds: ['docs', 'knowledge'],
        filters: { languages: ['zh'] },
      }))
    },
  })

  const plan = await planner.plan({ text: 'BM25 retrieval', kinds: ['web'] })

  assert.equal(request.url, 'http://localhost:1234/v1/chat/completions')
  assert.equal(request.body.model, 'mock-planner')
  assert.equal(request.body.response_format.type, 'json_object')
  assert.equal(plan.strategy, 'llm')
  assert.equal(plan.queries[0], 'BM25 retrieval')
  assert.ok(plan.queries.includes('BM25 tuning'))
  assert.deepEqual(plan.kinds, ['docs', 'knowledge'])
  assert.deepEqual(plan.filters.languages, ['zh'])
  assert.ok(plan.diagnostics.some(item => item.code === 'planner_llm'))
})

test('OpenAI-compatible planner falls back on timeout', async () => {
  const planner = new OpenAICompatibleQueryPlanner({
    url: 'http://localhost:1234/v1/chat/completions',
    model: 'mock-planner',
    timeoutMs: 10,
    fetchImpl: async (_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true })
    }),
  })

  const plan = await planner.plan({ text: 'BM25 retrieval' })

  assert.equal(plan.strategy, 'deterministic')
  assert.ok(plan.queries.includes('BM25 retrieval'))
  assert.ok(plan.diagnostics.some(item => item.code === 'planner_llm_timeout' && item.retryable === true))
})

test('OpenAI-compatible planner enforces a hard timeout when fetch ignores AbortSignal', async () => {
  const planner = new OpenAICompatibleQueryPlanner({
    url: 'http://localhost:1234/v1/chat/completions',
    model: 'mock-planner',
    timeoutMs: 20,
    fetchImpl: async () => new Promise(() => {}),
  })

  const started = Date.now()
  const plan = await planner.plan({ text: 'BM25 retrieval' })

  assert.ok(Date.now() - started < 1_000)
  assert.equal(plan.strategy, 'deterministic')
  assert.ok(plan.diagnostics.some(item => item.code === 'planner_llm_timeout' && item.retryable === true))
})

test('OpenAI-compatible planner falls back on bad JSON and invalid schema', async () => {
  const badJson = new OpenAICompatibleQueryPlanner({
    url: 'http://localhost:1234/v1/chat/completions',
    model: 'mock-planner',
    fetchImpl: async () => jsonResponse('not json'),
  })
  const badJsonPlan = await badJson.plan({ text: 'BM25 retrieval' })
  assert.equal(badJsonPlan.strategy, 'deterministic')
  assert.ok(badJsonPlan.diagnostics.some(item => item.code === 'planner_llm_bad_json'))

  const badSchema = new OpenAICompatibleQueryPlanner({
    url: 'http://localhost:1234/v1/chat/completions',
    model: 'mock-planner',
    fetchImpl: async () => jsonResponse(JSON.stringify({ queries: 123 })),
  })
  const badSchemaPlan = await badSchema.plan({ text: 'BM25 retrieval' })
  assert.equal(badSchemaPlan.strategy, 'deterministic')
  assert.ok(badSchemaPlan.diagnostics.some(item => item.code === 'planner_llm_invalid_plan'))

  const badHttpBody = new OpenAICompatibleQueryPlanner({
    url: 'http://localhost:1234/v1/chat/completions',
    model: 'mock-planner',
    fetchImpl: async () => new Response('not json', { status: 200 }),
  })
  const badHttpBodyPlan = await badHttpBody.plan({ text: 'BM25 retrieval' })
  assert.equal(badHttpBodyPlan.strategy, 'deterministic')
  assert.ok(badHttpBodyPlan.diagnostics.some(item => item.code === 'planner_llm_bad_json'))
})

test('OpenAI-compatible planner respects caller abort instead of hiding it as fallback', async () => {
  const controller = new AbortController()
  controller.abort(new Error('caller stopped'))
  const planner = new OpenAICompatibleQueryPlanner({
    url: 'http://localhost:1234/v1/chat/completions',
    model: 'mock-planner',
    fetchImpl: async () => {
      throw new Error('fetch should not run')
    },
  })

  await assert.rejects(planner.plan({ text: 'BM25 retrieval' }, { signal: controller.signal }), /caller stopped/)
})
