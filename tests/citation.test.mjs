import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import test from 'node:test'
import { assessClaim } from '../dist/src/citation/index.js'
import { sentenceRanges } from '../dist/src/citation/text.js'

function evidence(overrides = {}) {
  const content = overrides.content ?? 'SQLite vec provides vector search for local applications.'
  const quote = overrides.quote ?? 'SQLite vec provides vector search'
  const start = overrides.start ?? content.indexOf(quote)
  return {
    id: overrides.id ?? 'e1',
    provider: 'mock',
    kind: 'web',
    title: overrides.title ?? 'Mock evidence',
    url: overrides.url ?? 'https://example.com/source',
    snippet: overrides.snippet ?? quote,
    score: 1,
    citations: overrides.citations ?? [{ quote, start, end: start + quote.length, locator: overrides.locator ?? 'README' }],
    metadata: {},
    content,
    ...overrides,
  }
}

test('sentence ranges split English sentences without breaking domains or decimals', () => {
  const content = 'Node.js v1.2 works. It returns evidence. Done!'
  const ranges = sentenceRanges(content)
  assert.deepEqual(ranges.map(range => range.text), ['Node.js v1.2 works.', 'It returns evidence.', 'Done!'])
  for (const range of ranges) assert.equal(content.slice(range.start, range.end), range.text)
})

async function withServer(handler, run) {
  const server = createServer(handler)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address !== null && typeof address !== 'string')
  const baseURL = `http://127.0.0.1:${address.port}`
  try {
    return await run(baseURL)
  } finally {
    server.closeAllConnections?.()
    await new Promise(resolve => server.close(resolve))
  }
}

test('heuristic returns support with bound evidence and exact citation offsets', async () => {
  const result = await assessClaim({
    claim: 'SQLite vec provides vector search',
    evidence: [evidence()],
  })
  assert.equal(result.label, 'support')
  assert.equal(result.method, 'heuristic')
  assert.ok(result.confidence >= 0.55)
  assert.deepEqual(result.evidenceIds, ['e1'])
  assert.equal(result.citations.length, 1)
  const citation = result.citations[0]
  assert.equal(citation.quote, 'SQLite vec provides vector search')
  assert.equal(citation.locator, 'README')
  assert.equal(citation.start, 0)
  assert.equal(citation.end, citation.quote.length)
})

test('heuristic returns refute for a negation mismatch', async () => {
  const result = await assessClaim({
    claim: 'The service is available',
    evidence: [evidence({
      content: 'The service is not available.',
      quote: 'The service is not available',
      title: 'Status',
    })],
  })
  assert.equal(result.label, 'refute')
  assert.equal(result.method, 'heuristic')
  assert.ok(result.confidence >= 0.55)
  assert.deepEqual(result.evidenceIds, ['e1'])
  assert.match(result.reasons.join('\n'), /negation mismatch/)
})

test('heuristic returns neutral when evidence is relevant but incomplete', async () => {
  const result = await assessClaim({
    claim: 'The service costs 10 dollars',
    evidence: [evidence({
      content: 'The service is provided by Acme.',
      quote: 'The service is provided by Acme',
      title: 'Vendor',
    })],
  })
  assert.equal(result.label, 'neutral')
  assert.ok(result.confidence < 0.55)
  assert.deepEqual(result.evidenceIds, ['e1'])
})

test('empty evidence returns unknown with zero confidence and no citations', async () => {
  const result = await assessClaim({ claim: 'Anything is true', evidence: [] })
  assert.equal(result.label, 'unknown')
  assert.equal(result.confidence, 0)
  assert.deepEqual(result.evidenceIds, [])
  assert.deepEqual(result.citations, [])
})

test('citation without offsets is rebound to the exact source slice', async () => {
  const content = 'Intro. SQLite vec provides vector search. Outro.'
  const result = await assessClaim({
    claim: 'SQLite vec provides vector search',
    evidence: [evidence({
      content,
      citations: [{ quote: 'SQLite vec provides vector search', locator: 'paragraph 1' }],
    })],
  })
  assert.equal(result.label, 'support')
  const citation = result.citations[0]
  assert.equal(citation.start, content.indexOf(citation.quote))
  assert.equal(citation.end, citation.start + citation.quote.length)
  assert.equal(content.slice(citation.start, citation.end), citation.quote)
})

test('invalid citation offsets are stripped and cannot produce confidence', async () => {
  const result = await assessClaim({
    claim: 'abc',
    evidence: [evidence({
      content: 'abcdef',
      quote: 'abc',
      citations: [{ quote: 'abc', start: 1, end: 4, locator: 'bad range' }],
    })],
  })
  assert.equal(result.label, 'unknown')
  assert.equal(result.confidence, 0)
  assert.deepEqual(result.citations, [])
  assert.ok(result.diagnostics.some(item => item.code === 'invalid_evidence_skipped'))
})

test('conflicting support and refute evidence resolves to neutral', async () => {
  const result = await assessClaim({
    claim: 'The service is available',
    evidence: [
      evidence({
        id: 'yes',
        content: 'The service is available.',
        quote: 'The service is available',
      }),
      evidence({
        id: 'no',
        content: 'The service is not available.',
        quote: 'The service is not available',
      }),
    ],
  })
  assert.equal(result.label, 'neutral')
  assert.deepEqual(new Set(result.evidenceIds), new Set(['yes', 'no']))
})

test('NLI timeout falls back to heuristic with a diagnostic', async () => {
  await withServer((_request, response) => {
    const timer = setTimeout(() => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ results: [] }))
    }, 120)
    response.on('close', () => clearTimeout(timer))
  }, async baseURL => {
    const result = await assessClaim({
      claim: 'SQLite vec provides vector search',
      evidence: [evidence()],
      options: { nli: { endpoint: `${baseURL}/nli`, timeoutMs: 20 } },
    })
    assert.equal(result.label, 'support')
    assert.equal(result.method, 'heuristic')
    assert.ok(result.diagnostics.some(item => item.code === 'nli_timeout'))
  })
})

test('NLI success returns nli method and re-verifies the model quote', async () => {
  await withServer((request, response) => {
    let body = ''
    request.setEncoding('utf8')
    request.on('data', chunk => { body += chunk })
    request.on('end', () => {
      const parsed = JSON.parse(body)
      assert.equal(parsed.claim, 'SQLite vec provides vector search')
      assert.equal(parsed.candidates.length, 1)
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end(JSON.stringify({
        results: [{
          evidenceId: 'e1',
          label: 'entailment',
          confidence: 0.93,
          quote: 'SQLite vec provides vector search',
        }],
      }))
    })
  }, async baseURL => {
    const result = await assessClaim({
      claim: 'SQLite vec provides vector search',
      evidence: [evidence()],
      options: { nli: { endpoint: `${baseURL}/nli`, timeoutMs: 500 } },
    })
    assert.equal(result.label, 'support')
    assert.equal(result.method, 'nli')
    assert.equal(result.confidence, 0.93)
    assert.ok(result.diagnostics.some(item => item.code === 'nli_used'))
    const citation = result.citations[0]
    assert.equal(citation.quote, 'SQLite vec provides vector search')
    assert.equal(citation.start, 0)
  })
})

test('NLI invalid quote is replaced by a verifiable heuristic citation', async () => {
  await withServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({
      results: [{ evidenceId: 'e1', label: 'support', confidence: 0.9, quote: 'not in the source' }],
    }))
  }, async baseURL => {
    const result = await assessClaim({
      claim: 'SQLite vec provides vector search',
      evidence: [evidence()],
      options: { nli: { endpoint: `${baseURL}/nli`, timeoutMs: 500 } },
    })
    assert.equal(result.label, 'support')
    assert.equal(result.method, 'nli')
    assert.equal(result.citations[0].quote, 'SQLite vec provides vector search')
    assert.ok(result.diagnostics.some(item => item.code === 'nli_quote_invalid'))
  })
})

test('NLI is not called when there is no evidence', async () => {
  let hits = 0
  await withServer((_request, response) => {
    hits += 1
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ results: [] }))
  }, async baseURL => {
    const result = await assessClaim({
      claim: 'Anything is true',
      evidence: [],
      options: { nli: { endpoint: `${baseURL}/nli`, timeoutMs: 100 } },
    })
    assert.equal(result.label, 'unknown')
    assert.equal(result.confidence, 0)
    assert.equal(hits, 0)
    assert.ok(result.diagnostics.some(item => item.code === 'nli_skipped_no_candidates'))
  })
})
