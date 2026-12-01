import type {
  ProviderDiagnostic,
  SearchContext,
  SearchEvidence,
  SearchKind,
  SearchQuery,
} from '../types.js'
import {
  applyCharBudget,
  dedupeEvidence,
  evidenceKey,
  itemChars,
  rankEvidence,
  validateEvidence,
} from '../util.js'
import { assessCoverage, HeuristicResearchAssessor } from './coverage.js'
import type {
  ResearchAssessment,
  ResearchAssessor,
  ResearchLoopOptions,
  ResearchPlan,
  ResearchPlanner,
  ResearchResult,
  ResearchRetriever,
  ResearchRound,
  ResearchStopReason,
} from './types.js'

const DEFAULT_OPTIONS = {
  maxRounds: 4,
  deadlineMs: 30_000,
  maxChars: 24_000,
  maxItems: 200,
  maxQueriesPerRound: 3,
  targetCoverage: 0.8,
  maxStaleRounds: 1,
  maxDiagnostics: 100,
} as const

const OPTION_LIMITS = {
  maxRounds: 20,
  deadlineMs: 300_000,
  maxChars: 10_000_000,
  maxItems: 10_000,
  maxQueriesPerRound: 10,
  maxStaleRounds: 5,
  maxDiagnostics: 10_000,
} as const

interface ResolvedOptions {
  readonly maxRounds: number
  readonly deadlineMs: number
  readonly maxChars: number
  readonly maxItems: number
  readonly maxQueriesPerRound: number
  readonly targetCoverage: number
  readonly maxStaleRounds: number
  readonly maxDiagnostics: number
}

function assertIntegerOption(name: keyof typeof OPTION_LIMITS, value: number, minimum: number): void {
  if (!Number.isInteger(value) || value < minimum || value > OPTION_LIMITS[name]) {
    throw new Error(`${name} must be an integer between ${minimum} and ${OPTION_LIMITS[name]}`)
  }
}

function resolveOptions(options: ResearchLoopOptions): ResolvedOptions {
  const maxRounds = options.maxRounds ?? DEFAULT_OPTIONS.maxRounds
  const deadlineMs = options.deadlineMs ?? DEFAULT_OPTIONS.deadlineMs
  const maxChars = options.maxChars ?? DEFAULT_OPTIONS.maxChars
  const maxItems = options.maxItems ?? DEFAULT_OPTIONS.maxItems
  const maxQueriesPerRound = options.maxQueriesPerRound ?? DEFAULT_OPTIONS.maxQueriesPerRound
  const maxStaleRounds = options.maxStaleRounds ?? DEFAULT_OPTIONS.maxStaleRounds
  const maxDiagnostics = options.maxDiagnostics ?? DEFAULT_OPTIONS.maxDiagnostics
  const targetCoverage = options.targetCoverage ?? DEFAULT_OPTIONS.targetCoverage
  assertIntegerOption('maxRounds', maxRounds, 1)
  assertIntegerOption('deadlineMs', deadlineMs, 1)
  assertIntegerOption('maxChars', maxChars, 0)
  assertIntegerOption('maxItems', maxItems, 1)
  assertIntegerOption('maxQueriesPerRound', maxQueriesPerRound, 1)
  assertIntegerOption('maxStaleRounds', maxStaleRounds, 1)
  assertIntegerOption('maxDiagnostics', maxDiagnostics, 1)
  if (!Number.isFinite(targetCoverage) || targetCoverage < 0 || targetCoverage > 1) {
    throw new Error('targetCoverage must be a finite number between 0 and 1')
  }
  return {
    maxRounds,
    deadlineMs,
    maxChars,
    maxItems,
    maxQueriesPerRound,
    targetCoverage,
    maxStaleRounds,
    maxDiagnostics,
  }
}

function validateQuery(query: SearchQuery): void {
  if (typeof query.text !== 'string' || query.text.trim().length === 0) {
    throw new Error('query.text must be a non-empty string')
  }
  if (query.limit !== undefined) assertIntegerOption('maxItems', query.limit, 1)
}

function diagnostic(
  level: ProviderDiagnostic['level'],
  code: string,
  message: string,
  metadata?: Readonly<Record<string, unknown>>,
): ProviderDiagnostic {
  return {
    level,
    code,
    message,
    provider: 'research',
    ...(metadata === undefined ? {} : { metadata }),
  }
}

function capDiagnostics(items: readonly ProviderDiagnostic[], maximum: number): ProviderDiagnostic[] {
  if (items.length <= maximum) return [...items]
  if (maximum === 1) {
    return [diagnostic('warn', 'research_diagnostics_budget_exceeded', `retained 1 of ${items.length} diagnostics`, {
      limit: 1,
      observed: items.length,
    })]
  }
  return [
    ...items.slice(0, maximum - 1),
    diagnostic('warn', 'research_diagnostics_budget_exceeded', `retained ${maximum} of ${items.length} diagnostics`, {
      limit: maximum,
      observed: items.length,
    }),
  ]
}

function raceWithSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason)
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(signal.reason)
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      value => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      reason => {
        signal.removeEventListener('abort', onAbort)
        reject(reason)
      },
    )
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const SEARCH_KINDS: readonly SearchKind[] = [
  'web', 'github', 'npm', 'arxiv', 'docs', 'security', 'news', 'site', 'knowledge',
]

function isSearchKind(value: unknown): value is SearchKind {
  return typeof value === 'string' && (SEARCH_KINDS as readonly string[]).includes(value)
}

function isProviderDiagnostic(value: unknown): value is ProviderDiagnostic {
  return isRecord(value)
    && (value.level === 'info' || value.level === 'warn' || value.level === 'error')
    && typeof value.code === 'string'
    && typeof value.message === 'string'
    && typeof value.provider === 'string'
}

function isResearchPlan(value: unknown): value is ResearchPlan {
  return isRecord(value)
    && Array.isArray(value.queries)
    && Array.isArray(value.kinds)
    && value.kinds.every(isSearchKind)
    && isRecord(value.filters)
    && (value.strategy === 'deterministic' || value.strategy === 'llm')
    && Array.isArray(value.diagnostics)
    && value.diagnostics.every(isProviderDiagnostic)
}

function isRetrieverResult(value: unknown): value is {
  readonly items: readonly SearchEvidence[]
  readonly diagnostics: readonly ProviderDiagnostic[]
} {
  return isRecord(value)
    && Array.isArray(value.items)
    && Array.isArray(value.diagnostics)
    && value.diagnostics.every(isProviderDiagnostic)
}

function isSearchEvidenceShape(value: unknown): value is SearchEvidence {
  return isRecord(value)
    && typeof value.id === 'string'
    && typeof value.provider === 'string'
    && isSearchKind(value.kind)
    && typeof value.title === 'string'
    && typeof value.snippet === 'string'
    && typeof value.score === 'number'
    && Number.isFinite(value.score)
    && Array.isArray(value.citations)
    && isRecord(value.metadata)
}

function normalizeQueries(
  plan: ResearchPlan,
  previousQueries: readonly string[],
  maximum: number,
): { queries: string[]; invalid: number } {
  const seen = new Set(previousQueries.map(query => query.toLowerCase()))
  const queries: string[] = []
  let invalid = 0
  for (const raw of plan.queries) {
    if (typeof raw !== 'string') {
      invalid += 1
      continue
    }
    const query = raw.trim().replace(/\s+/g, ' ')
    if (query.length === 0) {
      invalid += 1
      continue
    }
    const key = query.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    queries.push(query)
    if (queries.length >= maximum) break
  }
  return { queries, invalid }
}

function queryForRound(text: string, plan: ResearchPlan, original: SearchQuery): SearchQuery {
  const kinds = plan.kinds.length > 0 ? plan.kinds : original.kinds
  return {
    text,
    ...(kinds === undefined ? {} : { kinds }),
    filters: plan.filters,
    ...(original.limit === undefined ? {} : { limit: original.limit }),
    ...(original.locale === undefined ? {} : { locale: original.locale }),
  }
}

function totalChars(items: readonly SearchEvidence[]): number {
  return items.reduce((sum, item) => sum + itemChars(item), 0)
}

function isComplete(reason: ResearchStopReason, itemCount: number): boolean {
  return reason === 'coverage_target' || (reason === 'planner_exhausted' && itemCount > 0)
}

/**
 * UI-independent multi-round research loop.
 *
 * Each round is plan -> retrieve -> assess. The next planner call receives the
 * accumulated evidence and the latest assessment, which is the refine step.
 * Every stop path returns the evidence accumulated so far.
 */
export class ResearchLoop {
  readonly #planner: ResearchPlanner
  readonly #retriever: ResearchRetriever
  readonly #options: ResolvedOptions
  readonly #assessor: ResearchAssessor

  constructor(planner: ResearchPlanner, retriever: ResearchRetriever, options: ResearchLoopOptions = {}) {
    if (planner === undefined || typeof planner.plan !== 'function') throw new Error('planner.plan is required')
    if (retriever === undefined || typeof retriever.retrieve !== 'function') throw new Error('retriever.retrieve is required')
    this.#planner = planner
    this.#retriever = retriever
    this.#options = resolveOptions(options)
    this.#assessor = options.assessor ?? new HeuristicResearchAssessor()
  }

  async run(query: SearchQuery, context: SearchContext): Promise<ResearchResult> {
    validateQuery(query)
    const started = Date.now()
    const deadlineAt = started + this.#options.deadlineMs
    const controller = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort(new Error(`research deadline after ${this.#options.deadlineMs}ms`))
    }, this.#options.deadlineMs)
    const signal = context.signal.aborted
      ? context.signal
      : AbortSignal.any([context.signal, controller.signal])

    const diagnostics: ProviderDiagnostic[] = []
    const rounds: ResearchRound[] = []
    const previousQueries: string[] = []
    let accumulated: SearchEvidence[] = []
    let observedItems = 0
    let staleRounds = 0
    let stopReason: ResearchStopReason = 'max_rounds'
    let assessment: ResearchAssessment = assessCoverage({ query, evidence: [], round: 0, targetCoverage: this.#options.targetCoverage })

    const remainingContext = (): SearchContext => ({
      ...context,
      signal,
      deadlineMs: Math.max(0, deadlineAt - Date.now()),
      maxTotalItems: this.#options.maxItems,
      maxDiagnostics: this.#options.maxDiagnostics,
    })

    try {
      if (signal.aborted) {
        stopReason = timedOut ? 'deadline' : 'aborted'
      } else {
        for (let round = 1; round <= this.#options.maxRounds; round += 1) {
          if (signal.aborted) {
            stopReason = timedOut ? 'deadline' : 'aborted'
            break
          }
          const roundStarted = Date.now()
          let plan: unknown
          try {
            plan = await raceWithSignal(this.#planner.plan({
              query,
              round,
              previousQueries: [...previousQueries],
              evidence: accumulated,
              ...(round === 1 ? {} : { assessment }),
              context: remainingContext(),
            }), signal)
          } catch (error) {
            if (signal.aborted) {
              stopReason = timedOut ? 'deadline' : 'aborted'
            } else {
              stopReason = 'error'
              diagnostics.push(diagnostic('error', 'research_planner_failed', error instanceof Error ? error.message : String(error)))
            }
            break
          }

          if (!isResearchPlan(plan)) {
            stopReason = 'error'
            diagnostics.push(diagnostic('warn', 'research_invalid_plan', 'planner returned an invalid plan', { round }))
            rounds.push({
              round,
              queries: [],
              retrieved: 0,
              newEvidence: 0,
              coverage: assessment.coverage,
              missingTerms: assessment.missingTerms,
              durationMs: Date.now() - roundStarted,
            })
            break
          }
          diagnostics.push(...plan.diagnostics)
          const normalized = normalizeQueries(plan, previousQueries, this.#options.maxQueriesPerRound)
          if (normalized.invalid > 0) {
            diagnostics.push(diagnostic('warn', 'research_invalid_plan', `ignored ${normalized.invalid} invalid plan quer(y/ies)`, {
              round,
              invalid: normalized.invalid,
            }))
          }
          if (normalized.queries.length === 0) {
            stopReason = 'planner_exhausted'
            rounds.push({
              round,
              queries: [],
              retrieved: 0,
              newEvidence: 0,
              coverage: assessment.coverage,
              missingTerms: assessment.missingTerms,
              durationMs: Date.now() - roundStarted,
            })
            break
          }

          const beforeKeys = new Set(accumulated.map(evidenceKey))
          const roundItems: SearchEvidence[] = []
          const results = await Promise.allSettled(normalized.queries.map(text =>
            raceWithSignal(this.#retriever.retrieve(queryForRound(text, plan, query), remainingContext()), signal),
          ))
          for (const result of results) {
            if (result.status === 'rejected') {
              const reason = result.reason
              diagnostics.push(diagnostic(
                signal.aborted ? 'info' : 'error',
                signal.aborted ? 'research_aborted' : 'research_retriever_failed',
                reason instanceof Error ? reason.message : String(reason),
              ))
              continue
            }
            if (!isRetrieverResult(result.value)) {
              diagnostics.push(diagnostic('error', 'research_retriever_failed', 'retriever returned an invalid result structure', { round }))
              continue
            }
            observedItems += result.value.items.length
            diagnostics.push(...result.value.diagnostics)
            for (const raw of result.value.items) {
              if (!isSearchEvidenceShape(raw)) {
                diagnostics.push(diagnostic('error', 'research_retriever_failed', 'retriever returned a malformed evidence item', { round }))
                continue
              }
              try {
                const validated = validateEvidence(raw)
                roundItems.push(validated.item)
                if (validated.issues.length > 0) {
                  diagnostics.push(diagnostic('warn', 'research_invalid_evidence', validated.issues.map(issue => issue.message).join('; '), {
                    round,
                    issues: validated.issues,
                  }))
                }
              } catch (error) {
                diagnostics.push(diagnostic('warn', 'research_invalid_evidence', error instanceof Error ? error.message : String(error), { round }))
              }
            }
          }

          const merged = dedupeEvidence([...accumulated, ...roundItems])
          const newEvidence = merged.filter(item => !beforeKeys.has(evidenceKey(item))).length
          accumulated = merged
          previousQueries.push(...normalized.queries)

          try {
            assessment = await this.#assessor.assess({
              query,
              evidence: accumulated,
              round,
              targetCoverage: this.#options.targetCoverage,
            })
          } catch (error) {
            diagnostics.push(diagnostic('warn', 'research_assessor_failed', error instanceof Error ? error.message : String(error)))
            assessment = assessCoverage({ query, evidence: accumulated, round, targetCoverage: this.#options.targetCoverage })
          }

          rounds.push({
            round,
            queries: normalized.queries,
            retrieved: roundItems.length,
            newEvidence,
            coverage: assessment.coverage,
            missingTerms: assessment.missingTerms,
            durationMs: Date.now() - roundStarted,
          })

          if (signal.aborted) {
            stopReason = timedOut ? 'deadline' : 'aborted'
            break
          }
          if (assessment.sufficient) {
            stopReason = 'coverage_target'
            break
          }
          if (newEvidence === 0) {
            staleRounds += 1
            if (staleRounds >= this.#options.maxStaleRounds || accumulated.length === 0) {
              stopReason = 'no_new_evidence'
              break
            }
          } else {
            staleRounds = 0
          }
          if (totalChars(accumulated) > this.#options.maxChars) {
            stopReason = 'char_budget'
            break
          }
          if (accumulated.length > this.#options.maxItems) {
            stopReason = 'item_budget'
            break
          }
        }
      }
    } finally {
      clearTimeout(timer)
    }

    if (stopReason === 'max_rounds') {
      diagnostics.push(diagnostic('info', 'research_max_rounds', `stopped after ${this.#options.maxRounds} round(s)`, {
        maxRounds: this.#options.maxRounds,
      }))
    } else if (stopReason === 'no_new_evidence') {
      diagnostics.push(diagnostic('info', 'research_no_new_evidence', 'stopped because a round added no new evidence', {
        staleRounds,
      }))
    } else if (stopReason === 'planner_exhausted') {
      diagnostics.push(diagnostic('info', 'research_planner_exhausted', 'planner returned no new queries'))
    } else if (stopReason === 'deadline') {
      diagnostics.push(diagnostic('warn', 'research_deadline_exceeded', `research deadline after ${this.#options.deadlineMs}ms`, {
        deadlineMs: this.#options.deadlineMs,
      }))
    } else if (stopReason === 'aborted') {
      diagnostics.push(diagnostic('info', 'research_aborted', 'research aborted by caller'))
    }

    const ranked = rankEvidence(accumulated)
    const itemBudgetExceeded = ranked.length > this.#options.maxItems
    if (itemBudgetExceeded) {
      diagnostics.push(diagnostic('warn', 'research_item_budget_exceeded', `retained ${this.#options.maxItems} of ${ranked.length} evidence items`, {
        limit: this.#options.maxItems,
        observed: ranked.length,
      }))
    }
    const bounded = itemBudgetExceeded ? ranked.slice(0, this.#options.maxItems) : ranked
    const budgeted = applyCharBudget(bounded, this.#options.maxChars)
    if (budgeted.truncated) {
      diagnostics.push(diagnostic('warn', 'research_char_budget_exceeded', `evidence exceeded the ${this.#options.maxChars}-character budget`, {
        limit: this.#options.maxChars,
      }))
    }

    const complete = isComplete(stopReason, budgeted.items.length)
    return {
      query,
      items: budgeted.items,
      diagnostics: capDiagnostics(diagnostics, this.#options.maxDiagnostics),
      rounds,
      coverage: assessment.coverage,
      missingTerms: assessment.missingTerms,
      stopReason,
      partial: !complete,
      truncated: budgeted.truncated || itemBudgetExceeded,
      stats: {
        rounds: rounds.length,
        candidates: observedItems,
        returned: budgeted.items.length,
        durationMs: Date.now() - started,
      },
    }
  }
}

export async function runResearch(
  planner: ResearchPlanner,
  retriever: ResearchRetriever,
  query: SearchQuery,
  context: SearchContext,
  options: ResearchLoopOptions = {},
): Promise<ResearchResult> {
  return await new ResearchLoop(planner, retriever, options).run(query, context)
}

/** Adapt a SearchQuery/SearchResponse-style retriever (for example SearchOrchestrator) to the research loop. */
export function retrieverFromSearch(source: {
  search(query: SearchQuery, context: Pick<SearchContext, 'signal'>): Promise<{
    readonly items: readonly SearchEvidence[]
    readonly diagnostics: readonly ProviderDiagnostic[]
  }>
}): ResearchRetriever {
  return {
    retrieve(query, context) {
      return source.search(query, context)
    },
  }
}

export type { ResearchPlan }
