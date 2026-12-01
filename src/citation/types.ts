import type { EvidenceCitation, SearchEvidence } from '../types.js'

export type ClaimLabel = 'support' | 'refute' | 'neutral' | 'unknown'
export type ClaimMethod = 'heuristic' | 'nli'

/** Frozen v0.2 contract from docs/02-v2架构与契约.md. */
export interface ClaimSupport {
  readonly claim: string
  readonly label: ClaimLabel
  readonly confidence: number
  readonly evidenceIds: string[]
  readonly citations: EvidenceCitation[]
  readonly method: ClaimMethod
}

/** A citation whose quote can be checked against the selected evidence content. */
export interface ClaimCitation extends EvidenceCitation {
  readonly start: number
  readonly end: number
  readonly locator: string
}

export interface ClaimDiagnostic {
  readonly level: 'info' | 'warn' | 'error'
  readonly code: string
  readonly message: string
  readonly evidenceId?: string
  readonly metadata?: Readonly<Record<string, unknown>>
}

/** Explainable superset of the frozen ClaimSupport contract. */
export interface ClaimAssessment extends ClaimSupport {
  readonly citations: ClaimCitation[]
  readonly reasons: string[]
  readonly diagnostics: ClaimDiagnostic[]
}

export interface LocalNliOptions {
  /** Optional operator-configured local HTTP endpoint. Never derived from claim text. */
  readonly endpoint: string
  /** Per-request timeout. Default: 1500ms. */
  readonly timeoutMs?: number
  /** Optional headers for the local endpoint. */
  readonly headers?: Readonly<Record<string, string>>
  /** Minimum model confidence before an NLI label is accepted. Default: 0.55. */
  readonly minConfidence?: number
  /** Maximum evidence candidates sent to the model. Default: 5. */
  readonly maxCandidates?: number
}

export interface ClaimCitationOptions {
  /** Optional local NLI. When absent or unavailable, the heuristic is used. */
  readonly nli?: LocalNliOptions
  /** Maximum citations returned in the final assessment. Default: 3. */
  readonly maxCitations?: number
  /** Maximum evidence items considered. Default: 8. */
  readonly maxEvidence?: number
  /** Minimum term coverage for a citation to count as relevant. Default: 0.2. */
  readonly minRelevance?: number
}

export interface ClaimAssessmentRequest {
  readonly claim: string
  readonly evidence: readonly SearchEvidence[]
  readonly options?: ClaimCitationOptions
  readonly signal?: AbortSignal
}

export interface NliPrediction {
  readonly id?: string
  readonly evidenceId: string
  readonly label: ClaimLabel
  readonly confidence: number
  readonly quote?: string
  readonly locator?: string
}
