import assert from 'node:assert/strict'
import test from 'node:test'
import { startDemoServer } from '../dist/src/demo-server.js'

async function startDemo(t, options = {}) {
  const running = await startDemoServer({ host: '127.0.0.1', port: 0, ...options })
  t.after(() => running.close())
  return running.url
}

async function postJson(base, path, value) {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(value),
  })
}

test('demo server publishes an accessible static shell with a strict CSP', async t => {
  const base = await startDemo(t)
  const response = await fetch(`${base}/`)
  const html = await response.text()

  assert.equal(response.status, 200)
  assert.match(response.headers.get('content-type'), /^text\/html/)
  assert.match(response.headers.get('content-security-policy'), /default-src 'self'/)
  assert.match(response.headers.get('content-security-policy'), /frame-ancestors 'none'/)
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
  assert.match(html, /<title>Evidence Desk/)
  assert.match(html, /class="skip-link"/)
  assert.match(html, /<main id="main">/)
  assert.match(html, /<label for="query">/)
  assert.match(html, /aria-live="polite"/)
  assert.match(html, /<fieldset/)
  assert.match(html, /id="mode-answer"/)
  assert.match(html, /id="answer-panel"/)
  assert.match(html, /Answer with claim support/)
  assert.doesNotMatch(html, /<script[^>]+src="https?:/i)
  assert.doesNotMatch(html, /<link[^>]+href="https?:/i)
})

test('demo server publishes local CSS and JavaScript without CDN assets', async t => {
  const base = await startDemo(t)
  const cssResponse = await fetch(`${base}/styles.css`)
  const jsResponse = await fetch(`${base}/app.js`)
  const css = await cssResponse.text()
  const js = await jsResponse.text()

  assert.equal(cssResponse.status, 200)
  assert.match(cssResponse.headers.get('content-type'), /^text\/css/)
  assert.match(css, /prefers-reduced-motion/)
  assert.match(css, /:focus-visible/)
  assert.equal(jsResponse.status, 200)
  assert.match(jsResponse.headers.get('content-type'), /^text\/javascript/)
  assert.match(js, /fetch\(`\/api\//)
  assert.match(js, /createElement/)
  assert.match(js, /renderAnswer/)
  assert.match(js, /claim-badge/)
  assert.match(js, /answer_fallback/)
  assert.doesNotMatch(js, /https:\/\/cdn|unpkg|jsdelivr/i)
})

test('demo health endpoint reports deterministic local mode', async t => {
  const base = await startDemo(t)
  const response = await fetch(`${base}/api/health`)
  const body = await response.json()

  assert.equal(response.status, 200)
  assert.equal(body.ok, true)
  assert.equal(body.service, 'agent-search-core-demo')
  assert.equal(body.version, '0.3.3')
  assert.equal(body.mode, 'deterministic-fixture')
  assert.equal(body.liveNetwork, false)
})

test('demo metrics endpoint exposes bounded latency, citation, and answer success signals', async t => {
  const base = await startDemo(t)
  await postJson(base, '/api/search', { query: 'local-first evidence', limit: 3 })
  await postJson(base, '/api/answer', { query: 'verifiable citations', limit: 3 })
  const response = await fetch(`${base}/api/metrics`)
  const body = await response.json()

  assert.equal(response.status, 200)
  assert.ok(body.requests >= 2)
  assert.ok(body.latency.p50Ms !== null)
  assert.ok(body.citation.total > 0)
  assert.ok(body.answer.evaluated >= 1)
  assert.doesNotMatch(JSON.stringify(body), /local-first evidence|verifiable citations/)
})

test('demo search returns evidence cards data with citations and diagnostics', async t => {
  const base = await startDemo(t)
  const response = await postJson(base, '/api/search', { query: 'local-first evidence', limit: 6 })
  const body = await response.json()

  assert.equal(response.status, 200)
  assert.ok(body.items.length > 0)
  assert.ok(body.items.length <= 6)
  assert.equal(body.query.text, 'local-first evidence')
  assert.equal(body.stats.returned, body.items.length)
  assert.ok(body.diagnostics.some(item => item.code === 'demo_fixture'))
  for (const item of body.items) {
    for (const field of ['id', 'provider', 'kind', 'title', 'url', 'snippet', 'score', 'citations', 'metadata']) {
      assert.ok(Object.hasOwn(item, field), `missing ${field}`)
    }
    assert.equal(item.metadata.fixture, true)
    assert.equal(item.metadata.liveNetwork, false)
    assert.ok(item.citations.length > 0)
    const citation = item.citations[0]
    assert.equal(item.content.slice(citation.start, citation.end), citation.quote)
  }
})

test('demo search applies source-kind filters', async t => {
  const base = await startDemo(t)
  const response = await postJson(base, '/api/search', { query: 'evidence', kinds: ['docs'], limit: 10 })
  const body = await response.json()

  assert.equal(response.status, 200)
  assert.ok(body.items.length > 0)
  assert.ok(body.items.every(item => item.kind === 'docs'))
})

test('demo search returns a useful empty result instead of inventing evidence', async t => {
  const base = await startDemo(t)
  const response = await postJson(base, '/api/search', { query: 'zzzzunfindablefixture', limit: 6 })
  const body = await response.json()

  assert.equal(response.status, 200)
  assert.deepEqual(body.items, [])
  assert.ok(body.diagnostics.some(item => item.code === 'demo_no_fixture_match'))
})

test('demo research exposes rounds, coverage, stop reason, and accumulated evidence', async t => {
  const base = await startDemo(t)
  const response = await postJson(base, '/api/research', { query: 'local-first evidence', limit: 6 })
  const body = await response.json()

  assert.equal(response.status, 200)
  assert.ok(Array.isArray(body.rounds))
  assert.ok(body.rounds.length >= 1)
  assert.equal(typeof body.coverage, 'number')
  assert.equal(typeof body.stopReason, 'string')
  assert.ok(Array.isArray(body.missingTerms))
  assert.ok(body.items.length > 0)
  assert.ok(body.diagnostics.some(item => item.code === 'demo_fixture'))
  assert.ok(body.rounds.every(round => Array.isArray(round.queries) && typeof round.newEvidence === 'number'))
})

test('demo answer endpoint returns a grounded answer with citations and claim support', async t => {
  const base = await startDemo(t)
  const response = await postJson(base, '/api/answer', { query: 'local-first evidence', limit: 6 })
  const body = await response.json()

  assert.equal(response.status, 200)
  assert.equal(body.question, 'local-first evidence')
  assert.equal(body.strategy, 'deterministic')
  assert.match(body.answer, /\[1\]/)
  assert.ok(body.sentences.length > 0)
  assert.ok(body.sources.length > 0)
  assert.ok(body.claims.length > 0)
  assert.ok(body.search.items.length > 0)
  assert.ok(body.diagnostics.some(item => item.code === 'demo_fixture'))
  for (const sentence of body.sentences) {
    assert.ok(sentence.citationIndices.length > 0)
    assert.ok(['support', 'neutral', 'refute', 'unknown'].includes(sentence.claim.label))
    assert.equal(sentence.claim.method, 'heuristic')
    for (const citation of sentence.citations) {
      const source = body.search.items.find(item => item.id === sentence.claim.evidenceIds?.[0])
      if (source) assert.equal(source.content.slice(citation.start, citation.end), citation.quote)
    }
  }
  for (const source of body.sources) {
    assert.ok(source.citations.length > 0)
    assert.equal(source.index, body.sources.indexOf(source) + 1)
  }
})

test('demo answer endpoint returns an empty grounded answer when no evidence matches', async t => {
  const base = await startDemo(t)
  const response = await postJson(base, '/api/answer', { query: 'zzzzunfindablefixture', limit: 6 })
  const body = await response.json()

  assert.equal(response.status, 200)
  assert.equal(body.answer, '')
  assert.deepEqual(body.sentences, [])
  assert.deepEqual(body.sources, [])
  assert.deepEqual(body.search.items, [])
  assert.ok(body.diagnostics.some(item => item.code === 'answer_no_evidence'))
})

test('demo answer endpoint falls back to search evidence when answer generation fails', async t => {
  const base = await startDemo(t, {
    answerEngine: {
      async answer() {
        throw new Error('synthetic answer failure')
      },
    },
  })
  const response = await postJson(base, '/api/answer', { query: 'local-first evidence', limit: 3 })
  const body = await response.json()

  assert.equal(response.status, 200)
  assert.equal(body.answer, '')
  assert.deepEqual(body.sentences, [])
  assert.deepEqual(body.sources, [])
  assert.ok(body.search.items.length > 0)
  const fallback = body.diagnostics.find(item => item.code === 'answer_fallback')
  assert.ok(fallback)
  assert.equal(fallback.level, 'warn')
  assert.match(fallback.metadata.cause, /synthetic answer failure/)
})

test('demo answer endpoint validates answer budgets', async t => {
  const base = await startDemo(t)
  const response = await postJson(base, '/api/answer', { query: 'local-first evidence', maxSentences: 0 })
  const body = await response.json()

  assert.equal(response.status, 400)
  assert.equal(body.error.code, 'invalid_answer_option')
  assert.match(body.error.message, /maxSentences/)
})

test('demo API validates query, JSON, methods, and request size', async t => {
  const base = await startDemo(t)

  const emptyQuery = await postJson(base, '/api/search', { query: '   ' })
  assert.equal(emptyQuery.status, 400)
  assert.equal((await emptyQuery.json()).error.code, 'invalid_query')

  const invalidJson = await fetch(`${base}/api/search`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{not json',
  })
  assert.equal(invalidJson.status, 400)
  assert.equal((await invalidJson.json()).error.code, 'invalid_json')

  const wrongMethod = await fetch(`${base}/api/search`)
  assert.equal(wrongMethod.status, 405)
  assert.equal(wrongMethod.headers.get('allow'), 'POST')

  const oversized = await fetch(`${base}/api/search`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ query: 'x'.repeat(17_000) }),
  })
  assert.equal(oversized.status, 413)
  assert.equal((await oversized.json()).error.code, 'body_too_large')
})

test('demo static routing rejects traversal and unknown assets', async t => {
  const base = await startDemo(t)
  for (const path of ['/../package.json', '/%2e%2e/package.json', '/missing.js']) {
    const response = await fetch(`${base}${path}`)
    assert.equal(response.status, 404, path)
  }
})

test('demo response headers preserve a caller request id', async t => {
  const base = await startDemo(t)
  const response = await fetch(`${base}/api/health`, { headers: { 'x-request-id': 'demo-test-request' } })
  assert.equal(response.headers.get('x-request-id'), 'demo-test-request')
})
