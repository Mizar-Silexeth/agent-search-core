import type { RetrievalDocument, ScoredDocument, SemanticBackend } from './types.js'

export type Embedding = readonly number[]
export type EmbeddingLookup<T extends RetrievalDocument> = ReadonlyMap<string, Embedding> | ((document: T) => Embedding | undefined)

export interface InMemorySemanticOptions<T extends RetrievalDocument> {
  readonly embeddings: EmbeddingLookup<T>
  readonly embedQuery: (query: string, signal: AbortSignal) => Promise<Embedding>
}

export function cosineSimilarity(left: Embedding, right: Embedding): number | undefined {
  if (left.length === 0 || left.length !== right.length) return undefined
  let dot = 0
  let leftNorm = 0
  let rightNorm = 0
  for (let index = 0; index < left.length; index += 1) {
    const a = left[index]
    const b = right[index]
    if (a === undefined || b === undefined || !Number.isFinite(a) || !Number.isFinite(b)) return undefined
    dot += a * b
    leftNorm += a * a
    rightNorm += b * b
  }
  if (leftNorm === 0 || rightNorm === 0) return undefined
  return dot / Math.sqrt(leftNorm * rightNorm)
}

/** In-memory cosine baseline; production SQLite/vector backends can implement the same interface. */
export class InMemorySemanticBackend<T extends RetrievalDocument> implements SemanticBackend<T> {
  readonly id = 'semantic-memory'
  readonly #documents: readonly T[]
  readonly #embeddings: EmbeddingLookup<T>
  readonly #embedQuery: (query: string, signal: AbortSignal) => Promise<Embedding>

  constructor(documents: readonly T[], options: InMemorySemanticOptions<T>) {
    this.#documents = documents
    this.#embeddings = options.embeddings
    this.#embedQuery = options.embedQuery
  }

  #embedding(document: T): Embedding | undefined {
    if (typeof this.#embeddings === 'function') return this.#embeddings(document)
    return this.#embeddings.get(document.id)
  }

  async search(query: string, limit: number, signal: AbortSignal): Promise<ScoredDocument<T>[]> {
    if (signal.aborted) throw signal.reason
    if (!Number.isInteger(limit) || limit < 0) throw new Error('semantic limit must be a non-negative integer')
    if (limit === 0 || this.#documents.length === 0) return []
    const queryEmbedding = await this.#embedQuery(query, signal)
    if (signal.aborted) throw signal.reason

    const hits: ScoredDocument<T>[] = []
    for (const [index, document] of this.#documents.entries()) {
      if ((index & 255) === 0 && signal.aborted) throw signal.reason
      const embedding = this.#embedding(document)
      if (embedding === undefined) continue
      const score = cosineSimilarity(queryEmbedding, embedding)
      if (score !== undefined && Number.isFinite(score)) hits.push({ document, score })
    }
    hits.sort((left, right) => {
      if (left.score !== right.score) return right.score - left.score
      return left.document.id.localeCompare(right.document.id)
    })
    return hits.slice(0, Math.min(limit, hits.length))
  }
}

