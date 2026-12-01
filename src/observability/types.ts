import type { SearchEvidence } from '../types.js'

export interface ObservabilitySample {
  /** End-to-end request duration in milliseconds. */
  readonly durationMs: number
  /** Evidence returned by the request; used to compute citation metrics. */
  readonly items?: readonly SearchEvidence[]
  readonly providerCalls?: number
  readonly providerFailures?: number
  readonly providerTimeouts?: number
  /** Defaults to items.length === 0 when items is supplied. */
  readonly zeroResult?: boolean
  /** Whether an answer-based request met the caller's success contract. */
  readonly answerSuccess?: boolean
}

export interface CitationCounts {
  readonly total: number
  readonly valid: number
  readonly evidenceTotal: number
  readonly evidenceWithCitation: number
}

export interface ObservabilitySnapshot {
  readonly generatedAt: number
  readonly windowMs: number | null
  readonly requests: number
  readonly latency: {
    readonly p50Ms: number | null
    readonly p95Ms: number | null
    readonly p99Ms: number | null
  }
  readonly citation: {
    readonly precision: number | null
    readonly coverage: number | null
    readonly total: number
    readonly valid: number
  }
  readonly provider: {
    readonly calls: number
    readonly failures: number
    readonly timeouts: number
    readonly failureRate: number | null
    readonly timeoutRate: number | null
    readonly zeroResultRate: number | null
    readonly zeroResultEvaluated: number
  }
  readonly answer: {
    readonly successRate: number | null
    readonly evaluated: number
    readonly successes: number
  }
}

export interface ObservabilityOptions {
  /** Injectable millisecond clock. Defaults to Date.now. */
  readonly clock?: () => number
  /** If set, snapshots only include samples inside this trailing window. */
  readonly windowMs?: number
  /** Maximum retained samples. Oldest samples are dropped first. */
  readonly maxSamples?: number
}
