import type { ProviderDiagnostic, SearchFilters, SearchKind } from '../types.js'

/** Frozen v0.2 query-planning contract. */
export interface QueryPlan {
  queries: string[]
  kinds: SearchKind[]
  filters: SearchFilters
  strategy: 'deterministic' | 'llm'
  diagnostics: ProviderDiagnostic[]
}

export interface PlannerInput {
  readonly text: string
  readonly kinds?: readonly SearchKind[]
  readonly filters?: SearchFilters
  readonly locale?: string
}

export interface PlanOptions {
  readonly signal?: AbortSignal
}

export interface QueryPlanner {
  plan(input: PlannerInput, options?: PlanOptions): Promise<QueryPlan>
}

export interface DeterministicPlannerOptions {
  readonly maxQueries?: number
  readonly maxQueryChars?: number
}

export const SEARCH_KINDS: readonly SearchKind[] = [
  'web',
  'github',
  'npm',
  'arxiv',
  'docs',
  'security',
  'news',
  'site',
  'knowledge',
]

export function isSearchKind(value: unknown): value is SearchKind {
  return typeof value === 'string' && (SEARCH_KINDS as readonly string[]).includes(value)
}
