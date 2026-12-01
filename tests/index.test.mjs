import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import {
  SqliteIndex,
  SqliteLexicalBackend,
  SqliteSemanticBackend,
  createSqliteIndex,
} from '../dist/src/index/index.js'
import { HybridRetriever } from '../dist/src/retrieval/index.js'

function document(overrides = {}) {
  return {
    url: 'https://example.com/doc',
    title: 'Document',
    content: 'Document body.',
    citations: [],
    metadata: {},
    ...overrides,
  }
}

function testIndex(t, options = ':memory:') {
  const index = new SqliteIndex(options)
  t.after(() => index.close())
  return index
}

async function temporaryDirectory(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'agent-search-index-'))
  t.after(async () => {
    await rm(directory, { recursive: true, force: true })
  })
  return directory
}

test('empty SQLite index returns empty lexical/vector results and zero stats', (t) => {
  const index = testIndex(t)
  assert.deepEqual(index.searchLexical('anything'), [])
  assert.deepEqual(index.searchVector([1, 0]), [])
  assert.deepEqual(index.stats(), {
    documents: 0,
    chunks: 0,
    vectors: 0,
    documentsIndexed: 0,
    documentsUpdated: 0,
    duplicatesSkipped: 0,
    chunksIndexed: 0,
    vectorsIndexed: 0,
    bytesIndexed: 0,
  })
})

test('FTS5 indexes English headings and returns chunk locators', (t) => {
  const index = testIndex(t)
  const write = index.upsertDocument(document({
    url: 'https://example.com/runbook',
    title: 'Runbook',
    content: '# Guide\n\n## Rollback\n\nRollback restores the previous release.\n',
    citations: [{ quote: 'Rollback restores the previous release.', locator: '## Rollback' }],
    metadata: { source: 'fixture' },
  }))

  assert.equal(write.status, 'inserted')
  assert.equal(write.chunksWritten, 2)
  const hits = index.searchLexical('rollback')
  assert.equal(hits.length, 1)
  assert.equal(hits[0].heading, '## Rollback')
  assert.match(hits[0].locator, /## Rollback/)
  assert.match(hits[0].content, /Rollback restores/)
  assert.equal(hits[0].citations[0]?.quote, 'Rollback restores the previous release.')
  assert.equal(hits[0].metadata.source, 'fixture')
  assert.equal(hits[0].score > 0, true)
})

test('FTS5 supports unsegmented Chinese queries while preserving source text', (t) => {
  const index = testIndex(t)
  index.upsertDocument(document({
    url: 'https://example.com/ops',
    title: '运维手册',
    content: '# 运维\n\n## 回滚\n\n执行回滚流程以恢复服务。\n',
  }))

  const hits = index.searchLexical('回滚')
  assert.equal(hits.length, 1)
  assert.equal(hits[0].heading, '## 回滚')
  assert.match(hits[0].content, /执行回滚流程以恢复服务。/)
})

test('incremental indexing skips duplicates and replaces stale FTS chunks on update', (t) => {
  const index = testIndex(t)
  const first = document({ url: 'https://example.com/a', content: 'alpha original content\n' })
  const second = document({ url: 'https://example.com/b', content: 'beta separate content' })
  assert.equal(index.upsertDocument(first).status, 'inserted')
  assert.equal(index.upsertDocument(second).status, 'inserted')

  const duplicate = index.upsertDocument({ ...first, content: first.content.replace(/\n/g, '\r\n') })
  assert.equal(duplicate.status, 'duplicate')
  assert.equal(index.stats().documents, 2)
  assert.equal(index.stats().duplicatesSkipped, 1)

  const updated = index.upsertDocument({ ...first, content: 'gamma updated content' })
  assert.equal(updated.status, 'updated')
  assert.equal(index.stats().documents, 2)
  assert.equal(index.stats().documentsUpdated, 1)
  assert.equal(index.stats().chunksIndexed, 3)
  assert.deepEqual(index.searchLexical('alpha'), [])
  const gamma = index.searchLexical('gamma')
  assert.equal(gamma.length, 1)
  assert.equal(gamma[0].url, first.url)
})

test('content hash deduplicates identical bodies across different URLs', (t) => {
  const index = testIndex(t)
  const first = index.upsertDocument(document({
    url: 'https://example.com/first',
    content: 'same canonical body\n',
  }))
  const second = index.upsertDocument(document({
    url: 'https://example.com/second',
    content: 'same canonical body\r\n',
  }))

  assert.equal(first.status, 'inserted')
  assert.equal(second.status, 'duplicate')
  assert.equal(second.documentId, first.documentId)
  assert.equal(index.stats().documents, 1)
  assert.equal(index.stats().duplicatesSkipped, 1)
  assert.equal(index.getDocument('https://example.com/second'), undefined)
})

test('vectors are stored as Float32 BLOBs with a JSON mirror', async (t) => {
  const directory = await temporaryDirectory(t)
  const databasePath = path.join(directory, 'index.sqlite')
  const index = testIndex(t, databasePath)
  index.upsertDocument(document({
    chunks: [
      { content: 'alpha vector', vector: [1, 0] },
      { content: 'beta vector', vector: [0, 1] },
    ],
  }))

  const storedDocument = index.getDocument('https://example.com/doc')
  assert.ok(storedDocument)
  const stored = index.getChunks(storedDocument.id)
  assert.equal(stored.length, 2)
  assert.deepEqual(stored[0].vector, [1, 0])
  assert.deepEqual(stored[1].vector, [0, 1])

  const raw = new DatabaseSync(databasePath)
  try {
    const rows = raw.prepare(
      'SELECT typeof(vector_blob) AS blob_type, length(vector_blob) AS blob_bytes, vector_json FROM chunks ORDER BY ordinal',
    ).all()
    assert.equal(rows.length, 2)
    assert.equal(rows[0].blob_type, 'blob')
    assert.equal(rows[0].blob_bytes, 8)
    assert.deepEqual(JSON.parse(rows[0].vector_json), [1, 0])
  } finally {
    raw.close()
  }
})

test('cosine search ranks vectors and honors minScore', (t) => {
  const index = testIndex(t)
  index.upsertDocument(document({
    url: 'https://example.com/x',
    content: 'x axis document',
    chunks: [{ content: 'x axis', vector: [1, 0] }],
  }))
  index.upsertDocument(document({
    url: 'https://example.com/y',
    content: 'y axis document',
    chunks: [{ content: 'y axis', vector: [0, 1] }],
  }))
  index.upsertDocument(document({
    url: 'https://example.com/diagonal',
    content: 'diagonal document',
    chunks: [{ content: 'diagonal', vector: [0.8, 0.2] }],
  }))
  index.upsertDocument(document({
    url: 'https://example.com/zero',
    content: 'zero vector document',
    chunks: [{ content: 'zero vector', vector: [0, 0] }],
  }))

  const hits = index.searchVector([1, 0], { limit: 10 })
  assert.equal(hits[0].url, 'https://example.com/x')
  assert.equal(Math.abs(hits[0].score - 1) < 1e-6, true)
  assert.equal(hits[1].url, 'https://example.com/diagonal')
  assert.deepEqual(new Set(hits.slice(2).map(hit => hit.url)), new Set([
    'https://example.com/zero',
    'https://example.com/y',
  ]))
  assert.equal(hits.slice(2).every(hit => hit.score === 0), true)

  const filtered = index.searchVector([1, 0], { minScore: 0.5 })
  assert.deepEqual(filtered.map(hit => hit.url), [
    'https://example.com/x',
    'https://example.com/diagonal',
  ])
})

test('vector search skips dimension mismatches and handles Float32Array queries', (t) => {
  const index = testIndex(t)
  index.upsertDocument(document({
    url: 'https://example.com/two',
    content: 'two dimension document',
    chunks: [{ content: 'two dimensions', vector: [1, 0] }],
  }))
  index.upsertDocument(document({
    url: 'https://example.com/three',
    content: 'three dimension document',
    chunks: [{ content: 'three dimensions', vector: [1, 0, 0] }],
  }))

  const hits = index.searchVector(new Float32Array([1, 0]))
  assert.equal(hits.length, 1)
  assert.equal(hits[0].url, 'https://example.com/two')
})

test('persistent index reopens with documents, FTS rows, vectors, and counters intact', async (t) => {
  const directory = await temporaryDirectory(t)
  const databasePath = path.join(directory, 'persistent.sqlite')
  const first = new SqliteIndex(databasePath)
  first.upsertDocument(document({
    content: 'persistent rollback content',
    chunks: [{ content: 'persistent rollback content', heading: 'Rollback', vector: [1, 0] }],
  }))
  first.close()

  const second = testIndex(t, databasePath)
  assert.equal(second.stats().documents, 1)
  assert.equal(second.stats().vectors, 1)
  assert.equal(second.searchLexical('rollback').length, 1)
  assert.equal(second.searchVector([1, 0]).length, 1)
})

test('invalid documents and vectors fail loudly without partial writes', (t) => {
  const index = testIndex(t)
  assert.throws(() => index.upsertDocument(document({ url: '' })), /url/)
  assert.throws(() => index.upsertDocument(document({ vector: [Number.NaN, 0] })), /finite/)
  assert.throws(() => index.searchVector([]), /must not be empty/)
  assert.equal(index.stats().documents, 0)
})

test('factory helper returns the same persistent index API', (t) => {
  const index = createSqliteIndex({ databasePath: ':memory:' })
  t.after(() => index.close())
  assert.equal(index instanceof SqliteIndex, true)
  assert.equal(index.upsertDocument(document({ content: 'factory helper content' })).status, 'inserted')
  assert.equal(index.lexicalSearch('helper').length, 1)
  assert.equal(index.getStats().documents, 1)
})

test('SQLite backends plug directly into HybridRetriever', async (t) => {
  const index = testIndex(t)
  index.upsertDocument(document({
    url: 'https://example.com/hybrid',
    title: 'Hybrid rollback',
    content: 'hybrid rollback document',
    chunks: [{ content: 'hybrid rollback document', heading: 'Rollback', vector: [1, 0] }],
  }))
  const lexical = new SqliteLexicalBackend(index)
  const semantic = new SqliteSemanticBackend(index, {
    embedQuery: async () => [1, 0],
  })
  const retriever = new HybridRetriever({ lexical, semantic, limit: 5 })

  const result = await retriever.search('rollback')
  assert.equal(result.items.length, 1)
  assert.equal(result.items[0].document.title, 'Hybrid rollback')
  assert.deepEqual(new Set(result.items[0].sources), new Set(['lexical-sqlite', 'semantic-sqlite']))
  assert.equal(result.stats.lexicalCount, 1)
  assert.equal(result.stats.semanticCount, 1)
})
