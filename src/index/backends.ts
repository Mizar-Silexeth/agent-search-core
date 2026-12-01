import type {
  LexicalBackend,
  RetrievalDocument,
  ScoredDocument,
  SemanticBackend,
} from '../retrieval/types.js'
import { SqliteIndex } from './sqlite-index.js'
import type { IndexSearchHit, VectorInput } from './types.js'

export interface SqliteLexicalBackendOptions<T extends RetrievalDocument> {
  readonly toDocument?: (hit: IndexSearchHit) => T
}

export interface SqliteSemanticBackendOptions<T extends RetrievalDocument> {
  readonly embedQuery: (query: string, signal: AbortSignal) => VectorInput | Promise<VectorInput>
  readonly toDocument?: (hit: IndexSearchHit) => T
}

/** Adapts SQLite FTS5 chunk hits to the retrieval layer's lexical contract. */
export class SqliteLexicalBackend<T extends RetrievalDocument = RetrievalDocument> implements LexicalBackend<T> {
  readonly id = 'lexical-sqlite'
  readonly #index: SqliteIndex
  readonly #toDocument: (hit: IndexSearchHit) => T

  constructor(index: SqliteIndex, options: SqliteLexicalBackendOptions<T> = {}) {
    this.#index = index
    this.#toDocument = options.toDocument ?? defaultDocument as (hit: IndexSearchHit) => T
  }

  async search(query: string, limit: number, signal: AbortSignal): Promise<readonly ScoredDocument<T>[]> {
    signal.throwIfAborted()
    validateLimit(limit)
    if (limit === 0) return []
    const hits = this.#index.searchLexical(query, { limit })
    signal.throwIfAborted()
    return hits.map(hit => ({
      document: this.#toDocument(hit),
      score: hit.score,
      sources: [this.id],
    }))
  }
}

/** Adapts stored SQLite vectors to the retrieval layer's semantic contract. */
export class SqliteSemanticBackend<T extends RetrievalDocument = RetrievalDocument> implements SemanticBackend<T> {
  readonly id = 'semantic-sqlite'
  readonly #index: SqliteIndex
  readonly #embedQuery: (query: string, signal: AbortSignal) => VectorInput | Promise<VectorInput>
  readonly #toDocument: (hit: IndexSearchHit) => T

  constructor(index: SqliteIndex, options: SqliteSemanticBackendOptions<T>) {
    this.#index = index
    this.#embedQuery = options.embedQuery
    this.#toDocument = options.toDocument ?? defaultDocument as (hit: IndexSearchHit) => T
  }

  async search(query: string, limit: number, signal: AbortSignal): Promise<readonly ScoredDocument<T>[]> {
    signal.throwIfAborted()
    validateLimit(limit)
    if (limit === 0) return []
    const vector = await this.#embedQuery(query, signal)
    signal.throwIfAborted()
    const hits = this.#index.searchVector(vector, { limit })
    signal.throwIfAborted()
    return hits.map(hit => ({
      document: this.#toDocument(hit),
      score: hit.score,
      sources: [this.id],
    }))
  }
}

function defaultDocument(hit: IndexSearchHit): RetrievalDocument {
  return {
    id: hit.id,
    title: hit.title,
    content: hit.content,
    url: hit.url,
    metadata: hit.metadata,
  }
}

function validateLimit(limit: number): void {
  if (!Number.isInteger(limit) || limit < 0) throw new Error('index backend limit must be a non-negative integer')
}
