import type { ProviderDiagnostic } from '../types.js'

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

export interface RetrievalDocument {
  readonly id: string
  readonly title: string
  readonly content: string
  readonly url?: string
  readonly metadata?: Readonly<Record<string, unknown>>
}

export interface ScoredDocument<T extends RetrievalDocument = RetrievalDocument> {
  readonly document: T
  readonly score: number
  readonly sources?: readonly string[]
  readonly normalizedScore?: number
}

export interface LexicalBackend<T extends RetrievalDocument> {
  readonly id: string
  search(query: string, limit: number, signal: AbortSignal): Promise<readonly ScoredDocument<T>[]>
}

export interface SemanticBackend<T extends RetrievalDocument> {
  readonly id: string
  search(query: string, limit: number, signal: AbortSignal): Promise<readonly ScoredDocument<T>[]>
}

export interface Reranker<T extends RetrievalDocument> {
  readonly id: string
  rerank(query: string, items: readonly ScoredDocument<T>[], signal: AbortSignal): Promise<readonly ScoredDocument<T>[]>
}

export interface RetrievalStats {
  readonly candidates: number
  readonly returned: number
  readonly durationMs: number
  readonly lexicalCount: number
  readonly semanticCount: number
  readonly reranked: boolean
}

export interface RetrievalAblation {
  readonly lexical: boolean
  readonly semantic: boolean
  readonly rerank: boolean
}

export interface RetrievalResult<T extends RetrievalDocument> {
  readonly items: ScoredDocument<T>[]
  readonly diagnostics: ProviderDiagnostic[]
  readonly stats: RetrievalStats
  readonly ablation: RetrievalAblation
}

export interface HybridRetrieverOptions<T extends RetrievalDocument> {
  readonly lexical?: LexicalBackend<T>
  readonly semantic?: SemanticBackend<T>
  readonly reranker?: Reranker<T>
  readonly limit?: number
  readonly candidatesPerSource?: number
  readonly rerankCandidates?: number
  readonly rrfK?: number
  readonly lexicalWeight?: number
  readonly semanticWeight?: number
  readonly enableLexical?: boolean
  readonly enableSemantic?: boolean
  readonly enableRerank?: boolean
  readonly sourceTimeoutMs?: number
}

export interface RetrievalSearchOptions {
  readonly signal?: AbortSignal
}

export class RetrievalError extends Error {
  readonly code: string
  readonly retryable: boolean
  readonly metadata?: Readonly<Record<string, unknown>>

  constructor(code: string, message: string, retryable = false, metadata?: Readonly<Record<string, unknown>>) {
    super(message)
    this.name = 'RetrievalError'
    this.code = code
    this.retryable = retryable
    if (metadata !== undefined) this.metadata = metadata
  }
}
