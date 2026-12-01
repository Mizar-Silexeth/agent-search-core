import type {
  ProviderDiagnostic,
  SearchContext,
  SearchEvidence,
  SearchFilters,
  SearchKind,
  SearchQuery,
} from '../types.js'

/** A planner-produced query batch. Structurally compatible with the v0.2 QueryPlan contract. */
export interface ResearchPlan {
  readonly queries: readonly string[]
  readonly kinds: readonly SearchKind[]
  readonly filters: SearchFilters
  readonly strategy: 'deterministic' | 'llm'
  readonly diagnostics: readonly ProviderDiagnostic[]
}

export interface ResearchAssessment {
  /** Fraction of query terms covered by accumulated evidence, in [0, 1]. */
  readonly coverage: number
  readonly coveredTerms: readonly string[]
  readonly missingTerms: readonly string[]
  readonly sufficient: boolean
  readonly uniqueProviders: number
  readonly uniqueHosts: number
}

export interface ResearchAssessmentInput {
  readonly query: SearchQuery
  readonly evidence: readonly SearchEvidence[]
  readonly round: number
  readonly targetCoverage: number
}

export interface ResearchAssessor {
  assess(input: ResearchAssessmentInput): ResearchAssessment | Promise<ResearchAssessment>
}

export interface ResearchPlanInput {
  readonly query: SearchQuery
  readonly round: number
  readonly previousQueries: readonly string[]
  readonly evidence: readonly SearchEvidence[]
  readonly assessment?: ResearchAssessment
  readonly context: SearchContext
}

export interface ResearchPlanner {
  plan(input: ResearchPlanInput): Promise<ResearchPlan>
}

export interface ResearchRetriever {
  retrieve(query: SearchQuery, context: SearchContext): Promise<{
    readonly items: readonly SearchEvidence[]
    readonly diagnostics: readonly ProviderDiagnostic[]
  }>
}

export type ResearchStopReason =
  | 'coverage_target'
  | 'planner_exhausted'
  | 'max_rounds'
  | 'deadline'
  | 'aborted'
  | 'no_new_evidence'
  | 'char_budget'
  | 'item_budget'
  | 'error'

export interface ResearchRound {
  readonly round: number
  readonly queries: readonly string[]
  readonly retrieved: number
  readonly newEvidence: number
  readonly coverage: number
  readonly missingTerms: readonly string[]
  readonly durationMs: number
}

export interface ResearchStats {
  readonly rounds: number
  readonly candidates: number
  readonly returned: number
  readonly durationMs: number
}

export interface ResearchResult {
  readonly query: SearchQuery
  readonly items: readonly SearchEvidence[]
  readonly diagnostics: readonly ProviderDiagnostic[]
  readonly rounds: readonly ResearchRound[]
  readonly coverage: number
  readonly missingTerms: readonly string[]
  readonly stopReason: ResearchStopReason
  /** True when the loop stopped before reaching its coverage target or a clean planner exhaustion. */
  readonly partial: boolean
  /** True when evidence or diagnostics were cut by a hard budget. */
  readonly truncated: boolean
  readonly stats: ResearchStats
}

export interface ResearchLoopOptions {
  readonly maxRounds?: number
  readonly deadlineMs?: number
  readonly maxChars?: number
  readonly maxItems?: number
  readonly maxQueriesPerRound?: number
  readonly targetCoverage?: number
  /** Consecutive rounds with zero new evidence before stopping. Defaults to 1. */
  readonly maxStaleRounds?: number
  readonly maxDiagnostics?: number
  readonly assessor?: ResearchAssessor
}
