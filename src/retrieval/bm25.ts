import type { LexicalBackend, RetrievalDocument, ScoredDocument } from './types.js'

export type Tokenizer = (text: string) => readonly string[]

export interface InMemoryLexicalOptions {
  readonly k1?: number
  readonly b?: number
  readonly tokenizer?: Tokenizer
}

interface Posting {
  readonly documentIndex: number
  readonly tf: number
}

/** Unicode-aware baseline tokenizer: Han characters are individual terms, other words stay whole. */
export function defaultTokenizer(text: string): string[] {
  return text.normalize('NFKC').toLocaleLowerCase().match(/[\p{Script=Han}]|[\p{L}\p{N}]+/gu) ?? []
}

function assertFiniteParameter(name: string, value: number, minimum: number, maximum: number): void {
  if (!Number.isFinite(value) || value < minimum || value > maximum) {
    throw new Error(`${name} must be between ${minimum} and ${maximum}`)
  }
}

/**
 * Small, dependency-free BM25 baseline. The formula follows the Lucene/ATIRE
 * variant documented by bm25s and Tantivy; this is a clean-room TypeScript
 * implementation, not copied source.
 */
export class InMemoryLexicalBackend<T extends RetrievalDocument> implements LexicalBackend<T> {
  readonly id = 'lexical-memory'
  readonly #documents: readonly T[]
  readonly #tokenizer: Tokenizer
  readonly #k1: number
  readonly #b: number
  readonly #postings = new Map<string, Posting[]>()
  readonly #lengths: number[] = []
  #averageLength = 0

  constructor(documents: readonly T[], options: InMemoryLexicalOptions = {}) {
    this.#documents = documents
    this.#tokenizer = options.tokenizer ?? defaultTokenizer
    this.#k1 = options.k1 ?? 1.2
    this.#b = options.b ?? 0.75
    assertFiniteParameter('k1', this.#k1, 0, 10)
    assertFiniteParameter('b', this.#b, 0, 1)
    this.#build()
  }

  #build(): void {
    const mutable = new Map<string, Map<number, number>>()
    let totalLength = 0
    for (const [documentIndex, document] of this.#documents.entries()) {
      const tokens = this.#tokenizer(document.content)
      this.#lengths.push(tokens.length)
      totalLength += tokens.length
      const counts = new Map<string, number>()
      for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1)
      for (const [token, tf] of counts) {
        let byDocument = mutable.get(token)
        if (byDocument === undefined) {
          byDocument = new Map<number, number>()
          mutable.set(token, byDocument)
        }
        byDocument.set(documentIndex, tf)
      }
    }
    this.#averageLength = this.#documents.length === 0 ? 0 : totalLength / this.#documents.length
    for (const [token, byDocument] of mutable) {
      this.#postings.set(token, [...byDocument].map(([documentIndex, tf]) => ({ documentIndex, tf })))
    }
  }

  async search(query: string, limit: number, signal: AbortSignal): Promise<ScoredDocument<T>[]> {
    if (signal.aborted) throw signal.reason
    if (!Number.isInteger(limit) || limit < 0) throw new Error('lexical limit must be a non-negative integer')
    if (limit === 0 || this.#documents.length === 0 || this.#averageLength === 0) return []

    const queryTokens = this.#tokenizer(query)
    if (queryTokens.length === 0) return []
    const scores = new Float64Array(this.#documents.length)
    const documentCount = this.#documents.length

    for (const token of queryTokens) {
      const postings = this.#postings.get(token)
      if (postings === undefined || postings.length === 0) continue
      const documentFrequency = postings.length
      const idf = Math.log(1 + (documentCount - documentFrequency + 0.5) / (documentFrequency + 0.5))
      for (const posting of postings) {
        const length = this.#lengths[posting.documentIndex] ?? 0
        const normalization = this.#k1 * (1 - this.#b + this.#b * length / this.#averageLength)
        const denominator = posting.tf + normalization
        if (denominator === 0) continue
        scores[posting.documentIndex] = (scores[posting.documentIndex] ?? 0)
          + idf * (posting.tf * (this.#k1 + 1)) / denominator
      }
    }

    const hits: ScoredDocument<T>[] = []
    for (const [index, document] of this.#documents.entries()) {
      if ((index & 255) === 0 && signal.aborted) throw signal.reason
      const score = scores[index] ?? 0
      if (score > 0 && Number.isFinite(score)) hits.push({ document, score })
    }
    hits.sort((left, right) => {
      if (left.score !== right.score) return right.score - left.score
      return left.document.id.localeCompare(right.document.id)
    })
    return hits.slice(0, Math.min(limit, hits.length))
  }
}
