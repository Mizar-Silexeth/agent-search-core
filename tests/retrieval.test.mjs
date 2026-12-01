import assert from 'node:assert/strict'
import test from 'node:test'
import {
  HybridRetriever,
  HttpCrossEncoderReranker,
  InMemoryLexicalBackend,
  InMemorySemanticBackend,
  RetrievalError,
  cosineSimilarity,
  hybridRetrieverToResearch,
  normalizeScores,
  reciprocalRankFusion,
} from '../dist/src/retrieval/index.js'

const documents = [
  { id: 'a', title: 'BM25', content: 'BM25 is a lexical ranking function used by search engines.' },
  { id: 'b', title: 'Vectors', content: 'Dense embeddings capture semantic similarity between queries and documents.' },
  { id: 'c', title: 'Hybrid', content: 'Hybrid retrieval combines BM25 lexical scores and semantic vector search.' },
]

function scored(id, score) {
  const document = documents.find(item => item.id === id)
  assert.ok(document)
  return { document, score }
}

function staticBackend(id, hits) {
  return { id, search: async () => hits }
}

test('in-memory lexical backend implements BM25 ordering', async () => {
  const backend = new InMemoryLexicalBackend(documents)
  const hits = await backend.search('BM25', 10, new AbortController().signal)

  assert.equal(hits[0].document.id, 'a')
  assert.ok(hits.some(item => item.document.id === 'c'))
  assert.ok(hits.every(item => Number.isFinite(item.score) && item.score > 0))
})

test('in-memory semantic backend implements cosine ordering', async () => {
  const embeddings = new Map([
    ['a', [1, 0]],
    ['b', [0, 1]],
    ['c', [0.8, 0.2]],
  ])
  const backend = new InMemorySemanticBackend(documents, {
    embeddings,
    embedQuery: async () => [1, 0],
  })
  const hits = await backend.search('BM25', 10, new AbortController().signal)

  assert.equal(hits[0].document.id, 'a')
  assert.equal(hits[1].document.id, 'c')
  assert.ok(Math.abs(cosineSimilarity([1, 0], [0.8, 0.2]) - 0.9701425) < 1e-6)
})

test('score normalization and RRF fuse overlapping lists by document id', () => {
  const normalized = normalizeScores([scored('a', 10), scored('b', 20)])
  assert.equal(normalized[0].normalizedScore, 0)
  assert.equal(normalized[1].normalizedScore, 1)

  const fused = reciprocalRankFusion([
    [scored('a', 100), scored('b', 50), scored('c', 10)],
    [scored('b', 0.9), scored('c', 0.8), scored('a', 0.7)],
  ], { k: 60, sourceNames: ['lexical', 'semantic'] })

  assert.equal(fused[0].document.id, 'b')
  assert.equal(fused.length, 3)
  assert.deepEqual(fused.find(item => item.document.id === 'a').sources, ['lexical', 'semantic'])
})

test('hybrid retriever combines lexical and semantic sources with RRF', async () => {
  const retriever = new HybridRetriever({
    lexical: staticBackend('lexical-mock', [scored('a', 100), scored('b', 50), scored('c', 10)]),
    semantic: staticBackend('semantic-mock', [scored('b', 0.9), scored('c', 0.8), scored('a', 0.7)]),
    limit: 3,
    rrfK: 60,
  })

  const result = await retriever.search('BM25')

  assert.equal(result.items[0].document.id, 'b')
  assert.equal(result.items.length, 3)
  assert.equal(result.stats.candidates, 6)
  assert.equal(result.stats.lexicalCount, 3)
  assert.equal(result.stats.semanticCount, 3)
  assert.deepEqual(result.ablation, { lexical: true, semantic: true, rerank: false })
})

test('rerank switch controls invocation and can change the fused order', async () => {
  let calls = 0
  const reranker = {
    id: 'rerank-mock',
    rerank: async () => {
      calls += 1
      return [scored('a', 0.9), scored('b', 0.1), scored('c', 0.05)]
    },
  }
  const options = {
    lexical: staticBackend('lexical-mock', [scored('a', 100), scored('b', 50), scored('c', 10)]),
    semantic: staticBackend('semantic-mock', [scored('b', 0.9), scored('c', 0.8), scored('a', 0.7)]),
    reranker,
    limit: 3,
  }

  const enabled = await new HybridRetriever(options).search('BM25')
  assert.equal(calls, 1)
  assert.equal(enabled.stats.reranked, true)
  assert.equal(enabled.items[0].document.id, 'a')
  assert.equal(enabled.ablation.rerank, true)

  const disabled = await new HybridRetriever({ ...options, enableRerank: false }).search('BM25')
  assert.equal(calls, 1)
  assert.equal(disabled.stats.reranked, false)
  assert.equal(disabled.items[0].document.id, 'b')
  assert.equal(disabled.ablation.rerank, false)
})

test('lexical and semantic layers can be ablated independently', async () => {
  let semanticCalls = 0
  const lexicalOnly = await new HybridRetriever({
    lexical: staticBackend('lexical-mock', [scored('a', 1)]),
    semantic: {
      id: 'semantic-mock',
      search: async () => {
        semanticCalls += 1
        return [scored('b', 1)]
      },
    },
    enableSemantic: false,
  }).search('BM25')
  assert.equal(semanticCalls, 0)
  assert.equal(lexicalOnly.stats.semanticCount, 0)
  assert.deepEqual(lexicalOnly.ablation, { lexical: true, semantic: false, rerank: false })

  let lexicalCalls = 0
  const semanticOnly = await new HybridRetriever({
    lexical: {
      id: 'lexical-mock',
      search: async () => {
        lexicalCalls += 1
        return [scored('a', 1)]
      },
    },
    semantic: staticBackend('semantic-mock', [scored('b', 1)]),
    enableLexical: false,
  }).search('BM25')
  assert.equal(lexicalCalls, 0)
  assert.equal(semanticOnly.stats.lexicalCount, 0)
  assert.deepEqual(semanticOnly.ablation, { lexical: false, semantic: true, rerank: false })
})

test('one source failure is isolated and rerank failure falls back to RRF', async () => {
  const sourceFailure = await new HybridRetriever({
    lexical: {
      id: 'lexical-bad',
      search: async () => { throw new RetrievalError('boom', 'lexical unavailable', true) },
    },
    semantic: staticBackend('semantic-mock', [scored('b', 0.9)]),
  }).search('BM25')
  assert.equal(sourceFailure.items[0].document.id, 'b')
  assert.ok(sourceFailure.diagnostics.some(item => item.code === 'retrieval_lexical_failed'))

  const rerankFailure = await new HybridRetriever({
    lexical: staticBackend('lexical-mock', [scored('a', 2), scored('b', 1)]),
    reranker: {
      id: 'rerank-bad',
      rerank: async () => { throw new RetrievalError('bad_json', 'rerank returned invalid JSON') },
    },
  }).search('BM25')
  assert.equal(rerankFailure.items[0].document.id, 'a')
  assert.equal(rerankFailure.stats.reranked, false)
  assert.ok(rerankFailure.diagnostics.some(item => item.code === 'retrieval_rerank_failed'))
})

test('malformed lexical and semantic hits are isolated as source failures', async () => {
  const lexicalMalformed = await new HybridRetriever({
    lexical: staticBackend('lexical-bad', [{ score: 1 }]),
    semantic: staticBackend('semantic-mock', [scored('b', 0.9)]),
  }).search('BM25')
  assert.equal(lexicalMalformed.items[0].document.id, 'b')
  assert.ok(lexicalMalformed.diagnostics.some(item => item.code === 'retrieval_lexical_failed'))

  const semanticMalformed = await new HybridRetriever({
    lexical: staticBackend('lexical-mock', [scored('a', 1)]),
    semantic: staticBackend('semantic-bad', [{ document: { title: 'No id', content: 'bad' }, score: 1 }]),
  }).search('BM25')
  assert.equal(semanticMalformed.items[0].document.id, 'a')
  assert.ok(semanticMalformed.diagnostics.some(item => item.code === 'retrieval_semantic_failed'))
})

test('single-source zero weights fail fast at construction', () => {
  assert.throws(() => new HybridRetriever({
    lexical: staticBackend('lexical-mock', [scored('a', 1)]),
    lexicalWeight: 0,
  }), /lexicalWeight/)
  assert.throws(() => new HybridRetriever({
    semantic: staticBackend('semantic-mock', [scored('b', 1)]),
    semanticWeight: 0,
  }), /semanticWeight/)
})

test('source and rerank timeouts are hard deadlines even when backends ignore AbortSignal', async () => {
  const sourceTimeout = new HybridRetriever({
    lexical: { id: 'lexical-hang', search: async () => new Promise(() => {}) },
    semantic: staticBackend('semantic-mock', [scored('b', 0.9)]),
    sourceTimeoutMs: 20,
  })
  const sourceStarted = Date.now()
  const sourceResult = await sourceTimeout.search('BM25')
  assert.ok(Date.now() - sourceStarted < 1_000)
  assert.equal(sourceResult.items[0].document.id, 'b')
  assert.ok(sourceResult.diagnostics.some(item => item.code === 'retrieval_lexical_timeout'))

  const rerankTimeout = new HybridRetriever({
    lexical: staticBackend('lexical-mock', [scored('a', 2), scored('b', 1)]),
    reranker: { id: 'rerank-hang', rerank: async () => new Promise(() => {}) },
    sourceTimeoutMs: 20,
  })
  const rerankStarted = Date.now()
  const rerankResult = await rerankTimeout.search('BM25')
  assert.ok(Date.now() - rerankStarted < 1_000)
  assert.equal(rerankResult.items[0].document.id, 'a')
  assert.equal(rerankResult.stats.reranked, false)
  assert.ok(rerankResult.diagnostics.some(item => item.code === 'retrieval_rerank_failed'))
})

test('research adapter maps scored documents to SearchEvidence at the retrieval boundary', async () => {
  const retriever = new HybridRetriever({
    lexical: staticBackend('lexical-mock', [scored('a', 2), scored('b', 1)]),
  })
  const adapter = hybridRetrieverToResearch(retriever, (document, score, sources) => ({
    id: document.id,
    provider: 'lexical-mock',
    kind: 'web',
    title: document.title,
    snippet: document.content.slice(0, 48),
    score,
    citations: [],
    metadata: { sources },
  }))

  const result = await adapter.retrieve({ text: 'BM25' }, { signal: new AbortController().signal })

  assert.equal(result.items[0].id, 'a')
  assert.equal(result.items[0].provider, 'lexical-mock')
  assert.deepEqual(result.items[0].metadata.sources, ['lexical-mock'])
  assert.ok(Array.isArray(result.diagnostics))
})

test('HTTP cross-encoder adapter sends local rerank payload and parses scores', async () => {
  let request
  const reranker = new HttpCrossEncoderReranker({
    url: 'http://localhost:8080/rerank',
    model: 'mock-cross-encoder',
    fetchImpl: async (url, init) => {
      request = { url, body: JSON.parse(init.body) }
      return new Response(JSON.stringify({
        results: [
          { index: 1, relevance_score: 0.9 },
          { index: 0, relevance_score: 0.1 },
        ],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    },
  })

  const result = await reranker.rerank('BM25', [scored('a', 1), scored('b', 0.5)], new AbortController().signal)

  assert.equal(request.url, 'http://localhost:8080/rerank')
  assert.equal(request.body.model, 'mock-cross-encoder')
  assert.equal(request.body.query, 'BM25')
  assert.deepEqual(request.body.documents, documents.filter(item => item.id === 'a' || item.id === 'b').map(item => item.content))
  assert.equal(result[0].document.id, 'b')
  assert.equal(result[0].score, 0.9)
})
