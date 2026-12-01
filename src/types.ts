/** Core contracts for agent-search-core. No provider may depend on another provider. */

export type SearchKind =
  | 'web'
  | 'github'
  | 'npm'
  | 'arxiv'
  | 'docs'
  | 'security'
  | 'news'
  | 'site'
  | 'knowledge'

export interface EvidenceCitation {
  /** Verbatim quote from the source. */
  readonly quote: string
  /** Optional character offset in normalized content. */
  readonly start?: number
  /** Optional character end offset in normalized content. */
  readonly end?: number
  /** Human-readable locator: heading, line, section, page, commit, etc. */
  readonly locator?: string
}

export interface SearchEvidence {
  /** Stable id derived from provider + canonical locator. */
  readonly id: string
  readonly provider: string
  readonly kind: SearchKind
  readonly title: string
  readonly url?: string
  readonly snippet: string
  readonly content?: string
  readonly publishedAt?: string
  readonly author?: string
  readonly score: number
  readonly citations: readonly EvidenceCitation[]
  readonly metadata: Readonly<Record<string, unknown>>
}

export interface ProviderDiagnostic {
  readonly level: 'info' | 'warn' | 'error'
  readonly code: string
  readonly message: string
  readonly provider: string
  readonly durationMs?: number
  readonly retryable?: boolean
  readonly metadata?: Readonly<Record<string, unknown>>
}

export interface ProviderResult {
  readonly items: readonly SearchEvidence[]
  readonly diagnostics: readonly ProviderDiagnostic[]
}

export interface SearchFilters {
  readonly domains?: readonly string[]
  readonly excludeDomains?: readonly string[]
  readonly languages?: readonly string[]
  readonly since?: string
  readonly until?: string
  readonly maxAgeDays?: number
  readonly includeContent?: boolean
  readonly metadata?: Readonly<Record<string, unknown>>
}

export interface SearchQuery {
  readonly text: string
  readonly kinds?: readonly SearchKind[]
  readonly filters?: SearchFilters
  readonly limit?: number
  readonly locale?: string
}

export interface SearchContext {
  readonly signal: AbortSignal
  readonly now: Date
  readonly requestId: string
  readonly config: Readonly<Record<string, unknown>>
  /** Remaining global deadline in milliseconds. */
  readonly deadlineMs?: number
  /** Maximum total evidence items the orchestrator will retain. */
  readonly maxTotalItems?: number
  /** Maximum diagnostics the orchestrator will return. */
  readonly maxDiagnostics?: number
}

export interface SearchProvider {
  readonly id: string
  readonly kinds: readonly SearchKind[]
  search(query: SearchQuery, context: SearchContext): Promise<ProviderResult>
}

export interface SearchStats {
  readonly candidates: number
  readonly returned: number
  readonly durationMs: number
  readonly providerCount: number
}

export interface SearchResponse {
  readonly query: SearchQuery
  readonly items: readonly SearchEvidence[]
  readonly diagnostics: readonly ProviderDiagnostic[]
  readonly truncated: boolean
  readonly stats: SearchStats
}

export class ProviderError extends Error {
  readonly code: string
  readonly retryable: boolean
  readonly provider: string

  constructor(provider: string, code: string, message: string, retryable = false) {
    super(message)
    this.name = 'ProviderError'
    this.provider = provider
    this.code = code
    this.retryable = retryable
  }
}
