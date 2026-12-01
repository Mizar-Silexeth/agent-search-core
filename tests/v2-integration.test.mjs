import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import test from 'node:test'
import { assessClaim } from '../dist/src/citation/index.js'
import { crawlUrl } from '../dist/src/crawler/index.js'
import {
  SqliteIndex,
  SqliteLexicalBackend,
  SqliteSemanticBackend,
} from '../dist/src/index/index.js'
import { DeterministicQueryPlanner } from '../dist/src/planner/index.js'
import {
  HybridRetriever,
  hybridRetrieverToResearch,
} from '../dist/src/retrieval/index.js'
import { ResearchLoop } from '../dist/src/research/index.js'
import { itemChars } from '../dist/src/util.js'

const GUIDE_HTML = `<!doctype html><html lang="en"><head><title>Local Search Guide</title></head><body><main>
  <h1>Local Search Guide</h1>
  <p>SQLite FTS5 supports lexical search. Hybrid retrieval combines lexical and semantic evidence for local search.</p>
</main></body></html>`

const SEMANTIC_HTML = `<!doctype html><html lang="en"><head><title>Embedding Notes</title></head><body><main>
  <h1>Embedding Notes</h1>
  <p>Dense embeddings improve recall for local applications and complement keyword matching.</p>
</main></body></html>`

function context(requestId) {
  return {
    signal: new AbortController().signal,
    now: new Date(),
    requestId,
    config: {},
  }
}

async function startMockSite(t) {
  const server = createServer((request, response) => {
    const pathname = new URL(request.url ?? '/', 'http://127.0.0.1').pathname
    if (pathname === '/guide') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      response.end(GUIDE_HTML)
      return
    }
    if (pathname === '/semantic') {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      response.end(SEMANTIC_HTML)
      return
    }
    response.writeHead(404)
    response.end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  })
  const address = server.address()
  assert.ok(address !== null && typeof address !== 'string')
  return `http://127.0.0.1:${address.port}`
}

function toRetrievalDocument(hit) {
  return {
    id: hit.id,
    title: hit.title,
    content: hit.content,
    url: hit.url,
    metadata: {
      ...hit.metadata,
      citations: hit.citations,
      locator: hit.locator,
      snippet: hit.snippet,
    },
  }
}

function toSearchEvidence(document, score, sources) {
  const citations = Array.isArray(document.metadata?.citations) ? document.metadata.citations : []
  const snippet = typeof document.metadata?.snippet === 'string'
    ? document.metadata.snippet
    : document.content.slice(0, 160)
  return {
    id: document.id,
    provider: 'hybrid',
    kind: 'web',
    title: document.title,
    url: document.url,
    snippet,
    content: document.content,
    score,
    citations,
    metadata: {
      ...(document.metadata ?? {}),
      sources: sources ?? [],
    },
  }
}

async function buildPipeline(t) {
  const base = await startMockSite(t)
  const index = new SqliteIndex(':memory:')
  t.after(() => index.close())

  for (const [pathname, vector] of [['/guide', [1, 0]], ['/semantic', [0.6, 0.8]]]) {
    const crawled = await crawlUrl(`${base}${pathname}`, {
      allowInsecureLocalhost: true,
      respectRobots: false,
      followLinks: false,
      perHostDelayMs: 0,
    })
    assert.equal(crawled.documents.length, 1)
    assert.deepEqual(crawled.diagnostics, [])
    const document = crawled.documents[0]
    assert.equal(document.citations.length, 1)
    assert.equal(
      document.content.slice(document.citations[0].start, document.citations[0].end),
      document.citations[0].quote,
    )
    const write = index.upsertDocument({
      url: document.finalUrl,
      title: document.title,
      content: document.content,
      citations: document.citations,
      metadata: document.metadata,
      chunks: [{
        content: document.content,
        heading: document.title,
        locator: document.title,
      }],
      vector,
    })
    assert.equal(write.status, 'inserted')
    assert.equal(write.vectorsWritten, 1)
  }

  assert.equal(index.stats().documents, 2)
  assert.equal(index.stats().vectors, 2)

  const lexical = new SqliteLexicalBackend(index, { toDocument: toRetrievalDocument })
  const semantic = new SqliteSemanticBackend(index, {
    embedQuery: async () => [1, 0],
    toDocument: toRetrievalDocument,
  })
  const hybrid = new HybridRetriever({
    lexical,
    semantic,
    limit: 10,
    candidatesPerSource: 10,
    rrfK: 60,
  })
  const retriever = hybridRetrieverToResearch(hybrid, toSearchEvidence)
  const deterministic = new DeterministicQueryPlanner({ maxQueries: 3 })
  const planner = {
    async plan(input) {
      return deterministic.plan({
        text: input.query.text,
        ...(input.query.kinds === undefined ? {} : { kinds: input.query.kinds }),
        ...(input.query.filters === undefined ? {} : { filters: input.query.filters }),
      })
    },
  }
  return { planner, retriever }
}

function assertBoundCitation(item, citation) {
  assert.equal(typeof item.content, 'string')
  assert.ok(Number.isInteger(citation.start))
  assert.ok(Number.isInteger(citation.end))
  assert.equal(item.content.slice(citation.start, citation.end), citation.quote)
}

test('v0.2 full chain preserves evidence, citations, budgets, and diagnostics', async t => {
  const { planner, retriever } = await buildPipeline(t)
  const loop = new ResearchLoop(planner, retriever, {
    maxRounds: 2,
    maxQueriesPerRound: 3,
    targetCoverage: 1,
    maxChars: 100_000,
    maxItems: 10,
  })

  const result = await loop.run({ text: 'SQLite FTS5 hybrid retrieval', kinds: ['web'] }, context('v2-normal'))

  assert.equal(result.stopReason, 'coverage_target')
  assert.equal(result.partial, false)
  assert.equal(result.truncated, false)
  assert.equal(result.rounds.length, 1)
  assert.equal(result.coverage, 1)
  assert.equal(result.items.length, 2)
  assert.ok(result.diagnostics.some(item => item.code === 'planner_deterministic'))
  assert.ok(result.diagnostics.every(item => item.code !== 'research_char_budget_exceeded'))
  assert.ok(result.diagnostics.every(item => item.code !== 'research_item_budget_exceeded'))

  const guide = result.items.find(item => item.title === 'Local Search Guide')
  assert.ok(guide)
  assert.match(guide.content, /SQLite FTS5 supports lexical search/)
  assert.deepEqual(new Set(guide.metadata.sources), new Set(['lexical-sqlite', 'semantic-sqlite']))
  assert.equal(guide.citations.length, 1)
  assertBoundCitation(guide, guide.citations[0])

  const claim = await assessClaim({
    claim: 'SQLite FTS5 supports hybrid retrieval',
    evidence: result.items,
    options: { maxEvidence: 5, maxCitations: 2 },
  })
  assert.equal(claim.label, 'support')
  assert.equal(claim.method, 'heuristic')
  assert.ok(claim.confidence >= 0.55)
  assert.ok(claim.evidenceIds.includes(guide.id))
  assert.ok(claim.citations.length > 0)
  for (const citation of claim.citations) {
    const evidence = result.items.find(item => item.id === claim.evidenceIds.find(id => result.items.some(candidate => candidate.id === id && candidate.content?.slice(citation.start, citation.end) === citation.quote)))
    assert.ok(evidence)
    assertBoundCitation(evidence, citation)
  }

  const totalChars = result.items.reduce((sum, item) => sum + itemChars(item), 0)
  const charBudgetLoop = new ResearchLoop(planner, retriever, {
    maxRounds: 2,
    targetCoverage: 1,
    maxChars: totalChars - 1,
    maxItems: 10,
  })
  const charBudget = await charBudgetLoop.run({ text: 'SQLite FTS5 hybrid retrieval', kinds: ['web'] }, context('v2-char-budget'))
  assert.equal(charBudget.truncated, true)
  assert.ok(charBudget.diagnostics.some(item => item.code === 'research_char_budget_exceeded'))
  assert.ok(charBudget.items.reduce((sum, item) => sum + itemChars(item), 0) <= totalChars - 1)

  const itemBudgetLoop = new ResearchLoop(planner, retriever, {
    maxRounds: 2,
    targetCoverage: 1,
    maxChars: 100_000,
    maxItems: 1,
  })
  const itemBudget = await itemBudgetLoop.run({ text: 'SQLite FTS5 hybrid retrieval', kinds: ['web'] }, context('v2-item-budget'))
  assert.equal(itemBudget.truncated, true)
  assert.equal(itemBudget.items.length, 1)
  assert.ok(itemBudget.diagnostics.some(item => item.code === 'research_item_budget_exceeded'))
})
