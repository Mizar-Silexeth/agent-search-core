import { createHash } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { EvidenceCitation } from '../types.js'
import { autoChunkContent, compactSnippet, hashContent, normalizeContent, textForIndex, tokenize } from './text.js'
import type {
  IndexDocumentInput,
  IndexSearchHit,
  IndexSearchOptions,
  IndexStats,
  IndexWriteResult,
  SqliteIndexOptions,
  StoredIndexChunk,
  StoredIndexDocument,
} from './types.js'
import { cosineSimilarity, decodeVectorBlob, encodeVectorBlob, normalizeVector, vectorFromUnknown } from './vectors.js'

interface ResolvedSqliteIndexOptions {
  readonly databasePath: string
  readonly chunkChars: number
  readonly maxChunksPerDocument: number
  readonly maxVectorDimensions: number
  readonly defaultLimit: number
}

interface DocumentRow {
  readonly id: string
  readonly url: string
  readonly title: string
  readonly content: string
  readonly content_hash: string
  readonly citations_json: string
  readonly metadata_json: string
  readonly created_at: string
  readonly updated_at: string
}

interface ChunkRow {
  readonly id: string
  readonly document_id: string
  readonly ordinal: number
  readonly heading: string | null
  readonly locator: string
  readonly content: string
  readonly metadata_json: string
  readonly vector_blob: Uint8Array | null
  readonly vector_json: string | null
}

interface SearchRow extends ChunkRow {
  readonly url: string
  readonly title: string
  readonly citations_json: string
  readonly document_metadata_json: string
}

interface CounterRow {
  readonly name: string
  readonly value: number
}

interface CountRow {
  readonly value: number
}

interface MetaRow {
  readonly value: string
}

export class IndexValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'IndexValidationError'
  }
}

/** Persistent SQLite FTS5 document/chunk index with optional cosine search. */
export class SqliteIndex {
  readonly #database: DatabaseSync
  readonly #options: ResolvedSqliteIndexOptions
  #closed = false

  constructor(input: string | SqliteIndexOptions = ':memory:') {
    this.#options = resolveOptions(input)
    if (this.#options.databasePath !== ':memory:') {
      mkdirSync(path.dirname(this.#options.databasePath), { recursive: true })
    }
    this.#database = new DatabaseSync(this.#options.databasePath)
    try {
      this.#database.exec('PRAGMA foreign_keys = ON')
      this.#ensureSchema()
    } catch (error) {
      this.#database.close()
      throw error
    }
  }

  upsertDocument(input: IndexDocumentInput): IndexWriteResult {
    this.#assertOpen()
    const document = validateDocument(input)
    const contentHash = input.contentHash?.trim().toLowerCase() || hashContent(document.content)
    if (contentHash.length > 128) throw new IndexValidationError('contentHash must be at most 128 characters')
    const documentId = input.id?.trim() || `doc_${contentHash.slice(0, 24)}`
    if (documentId.length > 200) throw new IndexValidationError('document id must be at most 200 characters')
    let resolvedDocumentId = documentId

    const chunks = input.chunks ?? autoChunkContent(
      document.content,
      this.#options.chunkChars,
      this.#options.maxChunksPerDocument,
    )
    if (!Array.isArray(chunks)) throw new IndexValidationError('document chunks must be an array')
    if (chunks.length > this.#options.maxChunksPerDocument) {
      throw new IndexValidationError(`document has ${chunks.length} chunks; maximum is ${this.#options.maxChunksPerDocument}`)
    }
    const documentVector = input.vector === undefined
      ? undefined
      : normalizeVector(input.vector, this.#options.maxVectorDimensions)
    const now = new Date().toISOString()

    this.#database.exec('BEGIN')
    try {
      const existingByUrl = this.#database.prepare(
        'SELECT id, content_hash FROM documents WHERE url = ?',
      ).get(document.url) as { id?: unknown; content_hash?: unknown } | undefined
      const existingByHash = this.#database.prepare(
        'SELECT id, url FROM documents WHERE content_hash = ?',
      ).get(contentHash) as { id?: unknown; url?: unknown } | undefined

      if (existingByUrl !== undefined && existingByUrl.content_hash === contentHash) {
        this.#incrementCounter('duplicates_skipped', 1)
        this.#setMeta('last_indexed_at', now)
        this.#database.exec('COMMIT')
        return {
          status: 'duplicate',
          documentId: String(existingByUrl.id),
          contentHash,
          chunksWritten: 0,
          vectorsWritten: 0,
        }
      }

      if (existingByHash !== undefined && existingByHash.id !== existingByUrl?.id) {
        this.#incrementCounter('duplicates_skipped', 1)
        this.#setMeta('last_indexed_at', now)
        this.#database.exec('COMMIT')
        return {
          status: 'duplicate',
          documentId: String(existingByHash.id),
          contentHash,
          chunksWritten: 0,
          vectorsWritten: 0,
        }
      }

      const updating = existingByUrl !== undefined
      if (updating) resolvedDocumentId = String(existingByUrl.id)
      if (updating) this.#deleteChunks(resolvedDocumentId)
      if (updating) {
        this.#database.prepare(
          'UPDATE documents SET title = ?, content = ?, content_hash = ?, citations_json = ?, '
          + 'metadata_json = ?, updated_at = ? WHERE id = ?',
        ).run(
          document.title,
          document.content,
          contentHash,
          document.citationsJson,
          document.metadataJson,
          now,
          resolvedDocumentId,
        )
        this.#incrementCounter('documents_updated', 1)
      } else {
        this.#database.prepare(
          'INSERT INTO documents(id, url, title, content, content_hash, citations_json, metadata_json, created_at, updated_at) '
          + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        ).run(
          resolvedDocumentId,
          document.url,
          document.title,
          document.content,
          contentHash,
          document.citationsJson,
          document.metadataJson,
          now,
          now,
        )
        this.#incrementCounter('documents_indexed', 1)
      }

      const write = this.#insertChunks(resolvedDocumentId, document.title, chunks, documentVector)
      this.#incrementCounter('chunks_indexed', write.chunksWritten)
      this.#incrementCounter('vectors_indexed', write.vectorsWritten)
      this.#incrementCounter('bytes_indexed', Buffer.byteLength(document.content, 'utf8'))
      this.#setMeta('last_indexed_at', now)
      this.#database.exec('COMMIT')
      return {
        status: updating ? 'updated' : 'inserted',
        documentId: resolvedDocumentId,
        contentHash,
        chunksWritten: write.chunksWritten,
        vectorsWritten: write.vectorsWritten,
      }
    } catch (error) {
      try {
        this.#database.exec('ROLLBACK')
      } catch {
        // Preserve the original write error.
      }
      throw error
    }
  }

  searchLexical(query: string, options: IndexSearchOptions | number = {}): IndexSearchHit[] {
    this.#assertOpen()
    const resolved = typeof options === 'number' ? { limit: options } : options
    const terms = tokenize(query)
    if (terms.length === 0) return []
    const limit = this.#resolveLimit(resolved.limit)
    const match = terms.map(term => `"${term.replace(/"/g, '""')}"*`).join(' AND ')
    const rows = this.#database.prepare(
      'SELECT c.id, c.document_id, c.ordinal, c.heading, c.locator, c.content, c.metadata_json, '
      + 'c.vector_blob, c.vector_json, d.url, d.title, d.citations_json, d.metadata_json AS document_metadata_json, '
      + 'bm25(chunks_fts, 3.0, 2.0, 1.0) AS rank '
      + 'FROM chunks_fts '
      + 'JOIN chunks c ON c.fts_rowid = chunks_fts.rowid '
      + 'JOIN documents d ON d.id = c.document_id '
      + 'WHERE chunks_fts MATCH ? '
      + 'ORDER BY rank ASC, d.url ASC, c.ordinal ASC LIMIT ?',
    ).all(match, limit) as unknown as SearchRow[]

    const hits: IndexSearchHit[] = []
    for (const row of rows) {
      const rank = Number((row as SearchRow & { rank?: unknown }).rank)
      const score = Number.isFinite(rank) ? Math.max(0, -rank) : 0
      if (resolved.minScore !== undefined && score < resolved.minScore) continue
      hits.push(this.#toSearchHit(row, 'lexical', score))
    }
    return hits
  }

  searchVector(vector: IndexDocumentInput['vector'], options: IndexSearchOptions | number = {}): IndexSearchHit[] {
    this.#assertOpen()
    if (vector === undefined) throw new IndexValidationError('query vector is required')
    const resolved = typeof options === 'number' ? { limit: options } : options
    const queryVector = normalizeVector(vector, this.#options.maxVectorDimensions)
    const limit = this.#resolveLimit(resolved.limit)
    const rows = this.#database.prepare(
      'SELECT c.id, c.document_id, c.ordinal, c.heading, c.locator, c.content, c.metadata_json, '
      + 'c.vector_blob, c.vector_json, d.url, d.title, d.citations_json, d.metadata_json AS document_metadata_json '
      + 'FROM chunks c JOIN documents d ON d.id = c.document_id '
      + 'WHERE c.vector_blob IS NOT NULL OR c.vector_json IS NOT NULL',
    ).all() as unknown as SearchRow[]

    const scored: Array<{ row: SearchRow; score: number }> = []
    for (const row of rows) {
      const stored = decodeVectorBlob(row.vector_blob)
        ?? (row.vector_json === null ? undefined : vectorFromUnknown(parseJson(row.vector_json)))
      if (stored === undefined) continue
      const score = cosineSimilarity(queryVector, stored)
      if (score === undefined || !Number.isFinite(score)) continue
      if (resolved.minScore !== undefined && score < resolved.minScore) continue
      scored.push({ row, score })
    }
    scored.sort((left, right) => right.score - left.score
      || left.row.url.localeCompare(right.row.url)
      || left.row.ordinal - right.row.ordinal)
    return scored.slice(0, limit).map(({ row, score }) => this.#toSearchHit(row, 'vector', score))
  }

  getDocument(idOrUrl: string): StoredIndexDocument | undefined {
    this.#assertOpen()
    const row = this.#database.prepare(
      'SELECT * FROM documents WHERE id = ? OR url = ?',
    ).get(idOrUrl, idOrUrl) as unknown as DocumentRow | undefined
    if (row === undefined) return undefined
    return {
      id: row.id,
      url: row.url,
      title: row.title,
      content: row.content,
      contentHash: row.content_hash,
      citations: parseCitations(row.citations_json),
      metadata: parseRecord(row.metadata_json),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      chunks: this.getChunks(row.id),
    }
  }

  getChunks(documentId: string): StoredIndexChunk[] {
    this.#assertOpen()
    const rows = this.#database.prepare(
      'SELECT * FROM chunks WHERE document_id = ? ORDER BY ordinal ASC',
    ).all(documentId) as unknown as ChunkRow[]
    return rows.map(row => {
      const vector = decodeVectorBlob(row.vector_blob)
        ?? (row.vector_json === null ? undefined : vectorFromUnknown(parseJson(row.vector_json)))
      return {
        id: row.id,
        documentId: row.document_id,
        ordinal: row.ordinal,
        locator: row.locator,
        content: row.content,
        metadata: parseRecord(row.metadata_json),
        ...(row.heading === null ? {} : { heading: row.heading }),
        ...(vector === undefined ? {} : { vector }),
      }
    })
  }

  stats(): IndexStats {
    this.#assertOpen()
    const documents = this.#count('documents')
    const chunks = this.#count('chunks')
    const vectors = this.#database.prepare(
      'SELECT COUNT(*) AS value FROM chunks WHERE vector_blob IS NOT NULL OR vector_json IS NOT NULL',
    ).get() as unknown as CountRow
    const counters = this.#database.prepare('SELECT name, value FROM index_counters').all() as unknown as CounterRow[]
    const values = new Map(counters.map(row => [row.name, Number(row.value)]))
    const lastIndexedAt = this.#database.prepare(
      "SELECT value FROM index_meta WHERE key = 'last_indexed_at'",
    ).get() as MetaRow | undefined
    return {
      documents,
      chunks,
      vectors: Number(vectors.value),
      documentsIndexed: values.get('documents_indexed') ?? 0,
      documentsUpdated: values.get('documents_updated') ?? 0,
      duplicatesSkipped: values.get('duplicates_skipped') ?? 0,
      chunksIndexed: values.get('chunks_indexed') ?? 0,
      vectorsIndexed: values.get('vectors_indexed') ?? 0,
      bytesIndexed: values.get('bytes_indexed') ?? 0,
      ...(lastIndexedAt === undefined ? {} : { lastIndexedAt: lastIndexedAt.value }),
    }
  }

  close(): void {
    if (this.#closed) return
    this.#database.close()
    this.#closed = true
  }

  upsert(input: IndexDocumentInput): IndexWriteResult {
    return this.upsertDocument(input)
  }

  indexDocument(input: IndexDocumentInput): IndexWriteResult {
    return this.upsertDocument(input)
  }

  addDocument(input: IndexDocumentInput): IndexWriteResult {
    return this.upsertDocument(input)
  }

  lexicalSearch(query: string, options: IndexSearchOptions | number = {}): IndexSearchHit[] {
    return this.searchLexical(query, options)
  }

  vectorSearch(vector: IndexDocumentInput['vector'], options: IndexSearchOptions | number = {}): IndexSearchHit[] {
    return this.searchVector(vector, options)
  }

  getStats(): IndexStats {
    return this.stats()
  }

  #ensureSchema(): void {
    const version = this.#database.prepare('PRAGMA user_version').get() as { user_version?: unknown }
    if (Number(version.user_version) > 1) throw new Error(`unsupported index schema version: ${String(version.user_version)}`)
    this.#database.exec(`
      CREATE TABLE IF NOT EXISTS documents (
        id TEXT PRIMARY KEY,
        url TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        content_hash TEXT NOT NULL UNIQUE,
        citations_json TEXT NOT NULL,
        metadata_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS chunks (
        id TEXT PRIMARY KEY,
        document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
        ordinal INTEGER NOT NULL,
        heading TEXT,
        locator TEXT NOT NULL,
        content TEXT NOT NULL,
        metadata_json TEXT NOT NULL,
        vector_blob BLOB,
        vector_json TEXT,
        fts_rowid INTEGER,
        UNIQUE(document_id, ordinal)
      );
      CREATE INDEX IF NOT EXISTS chunks_document_idx ON chunks(document_id, ordinal);
      CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
        title,
        heading,
        content,
        tokenize = 'unicode61'
      );
      CREATE TABLE IF NOT EXISTS index_counters (
        name TEXT PRIMARY KEY,
        value INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS index_meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      INSERT OR IGNORE INTO index_counters(name, value) VALUES
        ('documents_indexed', 0),
        ('documents_updated', 0),
        ('duplicates_skipped', 0),
        ('chunks_indexed', 0),
        ('vectors_indexed', 0),
        ('bytes_indexed', 0);
      PRAGMA user_version = 1;
    `)
  }

  #insertChunks(
    documentId: string,
    documentTitle: string,
    chunks: readonly unknown[],
    documentVector: readonly number[] | undefined,
  ): { chunksWritten: number; vectorsWritten: number } {
    const insertChunk = this.#database.prepare(
      'INSERT INTO chunks(id, document_id, ordinal, heading, locator, content, metadata_json, vector_blob, vector_json, fts_rowid) '
      + 'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)',
    )
    const insertFts = this.#database.prepare(
      'INSERT INTO chunks_fts(title, heading, content) VALUES (?, ?, ?)',
    )
    const updateFtsRowid = this.#database.prepare('UPDATE chunks SET fts_rowid = ? WHERE id = ?')
    let vectorsWritten = 0

    for (let ordinal = 0; ordinal < chunks.length; ordinal += 1) {
      const input = chunks[ordinal]
      if (!isRecord(input) || typeof input.content !== 'string') {
        throw new IndexValidationError(`chunk ${ordinal} must contain string content`)
      }
      const content = normalizeContent(input.content)
      if (content.length === 0) throw new IndexValidationError(`chunk ${ordinal} content must not be empty`)
      const heading = typeof input.heading === 'string' && input.heading.length > 0 ? input.heading : undefined
      const locator = typeof input.locator === 'string' && input.locator.length > 0
        ? input.locator
        : `chunk ${ordinal + 1}`
      const metadata = input.metadata === undefined ? {} : input.metadata
      if (!isRecord(metadata)) throw new IndexValidationError(`chunk ${ordinal} metadata must be an object`)
      const vector = input.vector === undefined
        ? documentVector
        : normalizeVector(input.vector, this.#options.maxVectorDimensions)
      const chunkId = `chunk_${createHash('sha256')
        .update(`${documentId}\u0000${ordinal}`)
        .digest('hex')
        .slice(0, 24)}`

      insertChunk.run(
        chunkId,
        documentId,
        ordinal,
        heading ?? null,
        locator,
        content,
        JSON.stringify(metadata),
        vector === undefined ? null : encodeVectorBlob(vector),
        vector === undefined ? null : JSON.stringify(vector),
      )
      const fts = insertFts.run(
        textForIndex(documentTitle),
        textForIndex(heading ?? ''),
        textForIndex(content),
      )
      updateFtsRowid.run(Number(fts.lastInsertRowid), chunkId)
      if (vector !== undefined) vectorsWritten += 1
    }

    return { chunksWritten: chunks.length, vectorsWritten }
  }

  #deleteChunks(documentId: string): void {
    const rows = this.#database.prepare(
      'SELECT fts_rowid FROM chunks WHERE document_id = ?',
    ).all(documentId) as Array<{ fts_rowid?: unknown }>
    const deleteFts = this.#database.prepare('DELETE FROM chunks_fts WHERE rowid = ?')
    for (const row of rows) {
      if (typeof row.fts_rowid === 'number') deleteFts.run(row.fts_rowid)
    }
    this.#database.prepare('DELETE FROM chunks WHERE document_id = ?').run(documentId)
  }

  #toSearchHit(row: SearchRow, matchType: 'lexical' | 'vector', score: number): IndexSearchHit {
    const metadata = {
      ...parseRecord(row.document_metadata_json),
      ...parseRecord(row.metadata_json),
    }
    return {
      id: row.id,
      documentId: row.document_id,
      url: row.url,
      title: row.title,
      ...(row.heading === null ? {} : { heading: row.heading }),
      locator: row.locator,
      content: row.content,
      snippet: compactSnippet(row.content),
      score,
      matchType,
      citations: parseCitations(row.citations_json),
      metadata,
    }
  }

  #resolveLimit(value: number | undefined): number {
    if (value === undefined || !Number.isFinite(value)) return this.#options.defaultLimit
    return Math.min(100, Math.max(1, Math.floor(value)))
  }

  #incrementCounter(name: string, delta: number): void {
    this.#database.prepare('UPDATE index_counters SET value = value + ? WHERE name = ?').run(delta, name)
  }

  #setMeta(key: string, value: string): void {
    this.#database.prepare(
      'INSERT INTO index_meta(key, value) VALUES (?, ?) '
      + 'ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    ).run(key, value)
  }

  #count(table: 'documents' | 'chunks'): number {
    const row = this.#database.prepare(`SELECT COUNT(*) AS value FROM ${table}`).get() as unknown as CountRow
    return Number(row.value)
  }

  #assertOpen(): void {
    if (this.#closed) throw new Error('index is closed')
  }
}

export function createSqliteIndex(input: string | SqliteIndexOptions = ':memory:'): SqliteIndex {
  return new SqliteIndex(input)
}

function resolveOptions(input: string | SqliteIndexOptions): ResolvedSqliteIndexOptions {
  const options = typeof input === 'string' ? { databasePath: input } : input
  return {
    databasePath: options.databasePath ?? ':memory:',
    chunkChars: integerOption(options.chunkChars, 1_200, 100, 100_000, 'chunkChars'),
    maxChunksPerDocument: integerOption(options.maxChunksPerDocument, 1_000, 1, 100_000, 'maxChunksPerDocument'),
    maxVectorDimensions: integerOption(options.maxVectorDimensions, 4_096, 1, 100_000, 'maxVectorDimensions'),
    defaultLimit: integerOption(options.defaultLimit, 20, 1, 100, 'defaultLimit'),
  }
}

function validateDocument(input: IndexDocumentInput): {
  url: string
  title: string
  content: string
  citationsJson: string
  metadataJson: string
} {
  if (!isRecord(input)) throw new IndexValidationError('document must be an object')
  if (typeof input.url !== 'string' || input.url.trim().length === 0) {
    throw new IndexValidationError('document url must be a non-empty string')
  }
  if (typeof input.title !== 'string') throw new IndexValidationError('document title must be a string')
  if (typeof input.content !== 'string') throw new IndexValidationError('document content must be a string')
  if (!Array.isArray(input.citations) || input.citations.some(citation => !isRecord(citation) || typeof citation.quote !== 'string')) {
    throw new IndexValidationError('document citations must be an array of verbatim citations')
  }
  if (!isRecord(input.metadata)) throw new IndexValidationError('document metadata must be an object')
  return {
    url: input.url.trim(),
    title: input.title,
    content: normalizeContent(input.content),
    citationsJson: JSON.stringify(input.citations),
    metadataJson: JSON.stringify(input.metadata),
  }
}

function integerOption(value: number | undefined, fallback: number, minimum: number, maximum: number, name: string): number {
  if (value === undefined) return fallback
  if (!Number.isFinite(value)) throw new IndexValidationError(`${name} must be a finite number`)
  return Math.min(maximum, Math.max(minimum, Math.floor(value)))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value) as unknown
  } catch {
    return undefined
  }
}

function parseRecord(value: string): Record<string, unknown> {
  const parsed = parseJson(value)
  return isRecord(parsed) ? parsed : {}
}

function parseCitations(value: string): EvidenceCitation[] {
  const parsed = parseJson(value)
  if (!Array.isArray(parsed)) return []
  return parsed.filter((citation): citation is EvidenceCitation => (
    isRecord(citation) && typeof citation.quote === 'string'
  ))
}
