import type { EvidenceCitation } from '../types.js'

export type CrawlState = 'pending' | 'fetching' | 'indexed' | 'failed' | 'blocked'

export interface CrawlJob {
  readonly url: string
  readonly depth: number
  readonly priority: number
  readonly state: CrawlState
}

export interface CrawlerOptions {
  /** SQLite path. Defaults to an in-memory database. */
  readonly dbPath?: string
  readonly userAgent?: string
  readonly timeoutMs?: number
  readonly maxResponseBytes?: number
  /** Alias used by the CLI/MCP adapter. */
  readonly maxBytes?: number
  readonly maxRedirects?: number
  readonly maxPages?: number
  readonly maxDepth?: number
  /** Alias used by the CLI/MCP adapter. */
  readonly depth?: number
  readonly perHostDelayMs?: number
  readonly concurrency?: number
  /** Test/operator switch: allow HTTP(S) to loopback addresses only. */
  readonly allowInsecureLocalhost?: boolean
  readonly respectRobots?: boolean
  readonly followLinks?: boolean
  /** Optional browser renderer. Browser rendering is disabled unless render is true. */
  readonly renderer?: BrowserRenderer
  readonly render?: boolean
  readonly browserTimeoutMs?: number
  readonly maxContentChars?: number
  /** Alias used by the CLI/MCP adapter. */
  readonly maxChars?: number
  readonly maxLinksPerPage?: number
  /** Optional deterministic transport injection. Defaults to global fetch. */
  readonly fetchImpl?: typeof fetch
}

export interface CrawlRequestOptions {
  readonly signal?: AbortSignal
  readonly maxPages?: number
  readonly maxDepth?: number
  /** Alias for maxDepth. */
  readonly depth?: number
  readonly force?: boolean
  readonly followLinks?: boolean
}

export interface BrowserRenderRequest {
  readonly url: string
  readonly signal: AbortSignal
  readonly timeoutMs: number
  readonly maxBytes: number
  readonly userAgent: string
  /** Called for the initial navigation, every redirect, and every subresource. */
  readonly validateUrl: (url: URL) => Promise<void>
}

export interface BrowserRenderResult {
  readonly html: string
  readonly finalUrl: string
  readonly title?: string
  readonly status?: number
}

export interface BrowserRenderer {
  render(request: BrowserRenderRequest): Promise<BrowserRenderResult>
  close?(): void | Promise<void>
}

export interface CrawlDocument {
  readonly url: string
  readonly finalUrl: string
  readonly title: string
  readonly content: string
  readonly language: string
  readonly contentHash: string
  readonly citations: readonly EvidenceCitation[]
  readonly metadata: Readonly<Record<string, unknown>>
}

export interface CrawlDiagnostic {
  readonly level: 'info' | 'warn' | 'error'
  readonly code: string
  readonly message: string
  readonly url?: string
  readonly durationMs?: number
  readonly metadata?: Readonly<Record<string, unknown>>
}

export type CrawlItemState = 'indexed' | 'duplicate' | 'not-modified' | 'blocked' | 'failed' | 'skipped'

export interface CrawlItemResult {
  readonly url: string
  readonly state: CrawlItemState
  readonly document?: CrawlDocument
  readonly duplicateOf?: string
  readonly diagnostic?: CrawlDiagnostic
}

export interface CrawlStats {
  readonly discovered: number
  readonly fetched: number
  readonly indexed: number
  readonly duplicates: number
  readonly notModified: number
  readonly blocked: number
  readonly failed: number
  readonly skipped: number
}

export interface CrawlResult {
  readonly documents: readonly CrawlDocument[]
  readonly items: readonly CrawlItemResult[]
  readonly diagnostics: readonly CrawlDiagnostic[]
  readonly stats: CrawlStats
}

export interface FrontierEntry extends CrawlJob {
  readonly host: string
  readonly discoveredAt: number
  readonly updatedAt: number
  readonly lastAttemptAt?: number
  readonly lastStatus?: number
  readonly etag?: string
  readonly lastModified?: string
  readonly contentHash?: string
  readonly duplicateOf?: string
  readonly error?: string
}
