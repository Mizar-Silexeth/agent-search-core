import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import test from 'node:test'
import {
  ARXIV_PROVIDER_ID,
  DEFAULT_ARXIV_PROVIDER_ID,
  canonicalArxivId,
  createArxivProvider,
  parseArxivAtom,
} from '../../dist/src/providers/arxiv/index.js'
import { stableId } from '../../dist/src/util.js'

const ANCHOR_ABSTRACT = 'Despite recent improvements in open-domain dialogue models, state of the art models are trained and evaluated on short conversations with little context. In contrast, the long-term conversation setting has hardly been studied. In this work we collect and release a human-human dataset consisting of multiple chat sessions whereby the speaking partners learn about each other\'s interests and discuss the things they have learnt from past sessions. We show how existing models trained on existing datasets perform poorly in this long-term conversation setting in both automatic and human evaluations, and we study long-context models that can perform much better. In particular, we find retrieval-augmented methods and methods with an ability to summarize and recall previous conversations outperform the standard encoder-decoder architectures currently considered state of the art.'

const ANCHOR_ATOM = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns:opensearch="http://a9.com/-/spec/opensearch/1.1/" xmlns:arxiv="http://arxiv.org/schemas/atom" xmlns="http://www.w3.org/2005/Atom">
  <id>https://arxiv.org/api/local-fixture</id>
  <title>arXiv Query: Beyond Goldfish Memory</title>
  <updated>2026-11-30T00:00:00Z</updated>
  <opensearch:totalResults>1</opensearch:totalResults>
  <entry>
    <id>http://arxiv.org/abs/2107.07567v1</id>
    <title>Beyond Goldfish Memory: Long-Term Open-Domain Conversation</title>
    <updated>2021-07-15T19:01:08Z</updated>
    <link href="https://arxiv.org/abs/2107.07567v1" rel="alternate" type="text/html"/>
    <link href="https://arxiv.org/pdf/2107.07567v1" rel="related" type="application/pdf" title="pdf"/>
    <summary>${ANCHOR_ABSTRACT}</summary>
    <category term="cs.CL" scheme="http://arxiv.org/schemas/atom"/>
    <category term="cs.AI" scheme="http://arxiv.org/schemas/atom"/>
    <published>2021-07-15T19:01:08Z</published>
    <arxiv:primary_category term="cs.CL"/>
    <author><name>Jing Xu</name></author>
    <author><name>Arthur Szlam</name></author>
    <author><name>Jason Weston</name></author>
  </entry>
</feed>`

function context(overrides = {}) {
  return {
    signal: new AbortController().signal,
    now: new Date('2026-11-30T00:00:00Z'),
    requestId: 'arxiv-test',
    config: {},
    ...overrides,
  }
}

function parseEntryWithDates(published, updated) {
  const xml = `<feed xmlns="http://www.w3.org/2005/Atom">
    <entry>
      <id>http://arxiv.org/abs/2107.07567v1</id>
      <title>Date fixture</title>
      <summary>Date fixture abstract.</summary>
      <published>${published}</published>
      ${updated === undefined ? '' : `<updated>${updated}</updated>`}
    </entry>
  </feed>`
  return parseArxivAtom(xml).entries[0]
}

async function startMockServer(t, handler) {
  const server = createServer(handler)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  })
  const address = server.address()
  assert.ok(address !== null && typeof address === 'object')
  return `http://127.0.0.1:${address.port}/api/query`
}

test('happy path parses the Beyond Goldfish Memory anchor and required evidence fields', async t => {
  let requestUrl
  const endpoint = await startMockServer(t, (request, response) => {
    requestUrl = new URL(request.url ?? '/', 'http://127.0.0.1')
    response.writeHead(200, { 'content-type': 'application/atom+xml' })
    response.end(ANCHOR_ATOM)
  })
  const provider = createArxivProvider({ endpoint, requestIntervalMs: 0 })

  const result = await provider.search(
    { text: 'Beyond Goldfish Memory', limit: 5, filters: { includeContent: true } },
    context(),
  )

  assert.equal(ARXIV_PROVIDER_ID, 'arxiv')
  assert.equal(DEFAULT_ARXIV_PROVIDER_ID, 'arxiv')
  assert.equal(provider.id, 'arxiv')
  assert.deepEqual(provider.kinds, ['arxiv'])
  assert.equal(requestUrl.searchParams.get('search_query'), 'all:"Beyond Goldfish Memory"')
  assert.equal(requestUrl.searchParams.get('start'), '0')
  assert.equal(requestUrl.searchParams.get('max_results'), '5')
  assert.equal(requestUrl.searchParams.get('sortBy'), 'relevance')
  assert.equal(requestUrl.searchParams.get('sortOrder'), 'descending')

  assert.equal(result.items.length, 1)
  const item = result.items[0]
  assert.equal(item.id, stableId('arxiv', '2107.07567'))
  assert.equal(item.provider, 'arxiv')
  assert.equal(item.kind, 'arxiv')
  assert.equal(item.title, 'Beyond Goldfish Memory: Long-Term Open-Domain Conversation')
  assert.equal(item.url, 'https://arxiv.org/abs/2107.07567v1')
  assert.equal(item.publishedAt, '2021-07-15T19:01:08.000Z')
  assert.equal(item.author, 'Jing Xu, Arthur Szlam, Jason Weston')
  assert.equal(item.score, 1)
  assert.ok(item.snippet.length <= 1_000)
  if (ANCHOR_ABSTRACT.length > 1_000) assert.ok(item.snippet.endsWith('…'))
  assert.equal(item.content, ANCHOR_ABSTRACT)
  assert.deepEqual(item.citations, [{ quote: ANCHOR_ABSTRACT, locator: 'abstract' }])
  assert.equal(item.metadata.arxivId, '2107.07567')
  assert.equal(item.metadata.absUrl, 'https://arxiv.org/abs/2107.07567v1')
  assert.equal(item.metadata.pdfUrl, 'https://arxiv.org/pdf/2107.07567v1')
  assert.equal(item.metadata.updatedAt, '2021-07-15T19:01:08.000Z')
  assert.equal(item.metadata.primaryCategory, 'cs.CL')
  assert.deepEqual(item.metadata.authors, ['Jing Xu', 'Arthur Szlam', 'Jason Weston'])
  assert.deepEqual(item.metadata.categories, ['cs.CL', 'cs.AI'])
  assert.equal(result.diagnostics[0]?.code, 'arxiv_search_ok')
  assert.equal(result.diagnostics[0]?.metadata?.totalResults, 1)
})

test('empty Atom feed is valid and returns an informative diagnostic', async t => {
  const endpoint = await startMockServer(t, (_request, response) => {
    response.writeHead(200, { 'content-type': 'application/atom+xml' })
    response.end('<feed xmlns="http://www.w3.org/2005/Atom"><opensearch:totalResults xmlns:opensearch="http://a9.com/-/spec/opensearch/1.1/">0</opensearch:totalResults></feed>')
  })
  const provider = createArxivProvider({ endpoint, requestIntervalMs: 0 })
  const result = await provider.search({ text: 'no such paper' }, context())
  assert.deepEqual(result.items, [])
  assert.equal(result.diagnostics[0]?.level, 'info')
  assert.equal(result.diagnostics[0]?.code, 'arxiv_empty')
  assert.equal(result.diagnostics[0]?.metadata?.totalResults, 0)
})

test('pre-aborted signal prevents any network request', async t => {
  let requests = 0
  const endpoint = await startMockServer(t, (_request, response) => {
    requests += 1
    response.end(ANCHOR_ATOM)
  })
  const provider = createArxivProvider({ endpoint, requestIntervalMs: 0 })
  const controller = new AbortController()
  controller.abort()
  const result = await provider.search({ text: 'Beyond Goldfish Memory' }, context({ signal: controller.signal }))
  assert.equal(requests, 0)
  assert.deepEqual(result.items, [])
  assert.equal(result.diagnostics[0]?.code, 'arxiv_aborted')
})

test('upstream timeout is isolated as a diagnostic', async t => {
  const endpoint = await startMockServer(t, (_request, response) => {
    setTimeout(() => {
      if (!response.destroyed) response.end(ANCHOR_ATOM)
    }, 100)
  })
  const provider = createArxivProvider({ endpoint, requestIntervalMs: 0, timeoutMs: 20 })
  const result = await provider.search({ text: 'Beyond Goldfish Memory' }, context())
  assert.deepEqual(result.items, [])
  assert.equal(result.diagnostics[0]?.code, 'arxiv_timeout')
  assert.equal(result.diagnostics[0]?.metadata?.retryable, true)
})

test('upstream HTTP errors are isolated and marked retryable when appropriate', async t => {
  const endpoint = await startMockServer(t, (_request, response) => {
    response.writeHead(503, { 'content-type': 'text/plain' })
    response.end('temporarily unavailable')
  })
  const provider = createArxivProvider({ endpoint, requestIntervalMs: 0 })
  const result = await provider.search({ text: 'Beyond Goldfish Memory' }, context())
  assert.deepEqual(result.items, [])
  assert.equal(result.diagnostics[0]?.code, 'arxiv_http_error')
  assert.match(result.diagnostics[0]?.message ?? '', /HTTP 503/)
  assert.equal(result.diagnostics[0]?.metadata?.retryable, true)
})

test('malformed XML returns a parse diagnostic instead of partial evidence', async t => {
  const endpoint = await startMockServer(t, (_request, response) => {
    response.writeHead(200, { 'content-type': 'application/atom+xml' })
    response.end('<feed><entry><id>http://arxiv.org/abs/2107.07567v1</id></feed>')
  })
  const provider = createArxivProvider({ endpoint, requestIntervalMs: 0 })
  const result = await provider.search({ text: 'Beyond Goldfish Memory' }, context())
  assert.deepEqual(result.items, [])
  assert.equal(result.diagnostics[0]?.code, 'arxiv_parse_error')
})

test('response byte cap aborts oversized bodies', async t => {
  const endpoint = await startMockServer(t, (_request, response) => {
    response.writeHead(200, { 'content-type': 'application/atom+xml' })
    response.end(ANCHOR_ATOM)
  })
  const provider = createArxivProvider({ endpoint, requestIntervalMs: 0, maxResponseBytes: 32 })
  const result = await provider.search({ text: 'Beyond Goldfish Memory' }, context())
  assert.deepEqual(result.items, [])
  assert.equal(result.diagnostics[0]?.code, 'arxiv_response_too_large')
})

test('Atom boundary format handles prefixes, CDATA, entities, and old identifiers', () => {
  const xml = `<atom:feed xmlns:atom="http://www.w3.org/2005/Atom" xmlns:arxiv="http://arxiv.org/schemas/atom">
    <atom:entry>
      <atom:id>http://arxiv.org/abs/hep-th/9901001v2</atom:id>
      <atom:title>  A &amp; B  </atom:title>
      <atom:published>not-a-date</atom:published>
      <atom:summary><![CDATA[Raw <text> & symbols]]></atom:summary>
      <atom:category term='math.GT'/>
      <atom:link href='http://arxiv.org/pdf/hep-th/9901001v2' title='pdf'/>
      <arxiv:doi>10.1234/example</arxiv:doi>
    </atom:entry>
  </atom:feed>`
  const feed = parseArxivAtom(xml)
  assert.equal(feed.entries.length, 1)
  const entry = feed.entries[0]
  assert.equal(entry?.arxivId, 'hep-th/9901001')
  assert.equal(entry?.title, 'A & B')
  assert.equal(entry?.abstract, 'Raw <text> & symbols')
  assert.deepEqual(entry?.categories, ['math.GT'])
  assert.equal(entry?.pdfUrl, 'http://arxiv.org/pdf/hep-th/9901001v2')
  assert.equal(entry?.doi, '10.1234/example')
  assert.equal(entry?.publishedAt, undefined)
  assert.equal(canonicalArxivId('http://arxiv.org/abs/2107.07567v1'), '2107.07567')
  assert.equal(canonicalArxivId('http://arxiv.org/abs/2107.07567v9'), '2107.07567')
})

test('Atom date parsing omits impossible calendar dates', () => {
  const entry = parseEntryWithDates('2021-02-30T00:00:00Z', '2021-02-29T00:00:00Z')
  assert.ok(entry)
  assert.equal(entry.publishedAt, undefined)
  assert.equal(entry.updatedAt, undefined)
})

test('Atom date parsing requires complete RFC3339 date-times', () => {
  for (const value of [
    '2021-01-01',
    '2021-02-30',
    '2021-01-01T00:00:00',
    '2021-01-01 00:00:00Z',
    '2021-01-01T24:00:00Z',
    '2021-01-01T00:00:00+24:00',
  ]) {
    const entry = parseEntryWithDates(value, undefined)
    assert.ok(entry)
    assert.equal(entry.publishedAt, undefined, value)
  }
})

test('Atom date parsing accepts valid RFC3339 dates and normalizes offsets', () => {
  const entry = parseEntryWithDates('2020-02-29T23:59:59.1234+05:30', '2021-01-01t00:30:00+01:00')
  assert.ok(entry)
  assert.equal(entry.publishedAt, '2020-02-29T18:29:59.123Z')
  assert.equal(entry.updatedAt, '2020-12-31T23:30:00.000Z')
})

test('DTD declarations are rejected', () => {
  assert.throws(
    () => parseArxivAtom('<!DOCTYPE feed [<!ENTITY x "expanded">]><feed xmlns="http://www.w3.org/2005/Atom">&x;</feed>'),
    /DTD/,
  )
})

test('conservative request interval serializes concurrent searches', async t => {
  let active = 0
  let maxActive = 0
  let hits = 0
  const endpoint = await startMockServer(t, (_request, response) => {
    hits += 1
    active += 1
    maxActive = Math.max(maxActive, active)
    setTimeout(() => {
      active -= 1
      if (!response.destroyed) {
        response.writeHead(200, { 'content-type': 'application/atom+xml' })
        response.end(ANCHOR_ATOM)
      }
    }, 30)
  })
  const provider = createArxivProvider({ endpoint, requestIntervalMs: 80 })
  await Promise.all([
    provider.search({ text: 'first' }, context()),
    provider.search({ text: 'second' }, context()),
  ])
  assert.equal(hits, 2)
  assert.equal(maxActive, 1)
})

test('an aborted queued request does not let a later request overlap the active one', async t => {
  let active = 0
  let maxActive = 0
  const endpoint = await startMockServer(t, (_request, response) => {
    active += 1
    maxActive = Math.max(maxActive, active)
    setTimeout(() => {
      active -= 1
      if (!response.destroyed) {
        response.writeHead(200, { 'content-type': 'application/atom+xml' })
        response.end(ANCHOR_ATOM)
      }
    }, 80)
  })
  const provider = createArxivProvider({ endpoint, requestIntervalMs: 50 })
  const first = provider.search({ text: 'first' }, context())
  const controller = new AbortController()
  const aborted = provider.search({ text: 'aborted' }, context({ signal: controller.signal }))
  setTimeout(() => controller.abort(), 10)
  const third = provider.search({ text: 'third' }, context())
  const [firstResult, abortedResult, thirdResult] = await Promise.all([first, aborted, third])
  assert.equal(firstResult.items.length, 1)
  assert.equal(abortedResult.diagnostics[0]?.code, 'arxiv_aborted')
  assert.equal(thirdResult.items.length, 1)
  assert.equal(maxActive, 1)
})
