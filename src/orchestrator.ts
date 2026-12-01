import type {
  ProviderDiagnostic,
  ProviderResult,
  SearchContext,
  SearchEvidence,
  SearchProvider,
  SearchQuery,
  SearchResponse,
} from './types.js'
import { ProviderError } from './types.js'
import { applyCharBudget, dedupeEvidence, rankEvidence, validateEvidence } from './util.js'

export interface OrchestratorOptions {
  readonly maxChars?: number
  readonly defaultLimit?: number
  readonly maxConcurrency?: number
  /** Hard wall-clock budget for the whole search. Defaults to 30 seconds. */
  readonly deadlineMs?: number
  /** Maximum evidence items retained before fusion. */
  readonly maxTotalItems?: number
  /** Maximum diagnostics returned to the caller. */
  readonly maxDiagnostics?: number
}

const DEFAULT_OPTIONS = {
  maxChars: 24_000,
  defaultLimit: 12,
  maxConcurrency: 4,
  deadlineMs: 30_000,
  maxTotalItems: 1_000,
  maxDiagnostics: 100,
} as const

const OPTION_LIMITS = {
  maxChars: 10_000_000,
  defaultLimit: 1_000,
  maxConcurrency: 128,
  deadlineMs: 300_000,
  maxTotalItems: 10_000,
  maxDiagnostics: 10_000,
} as const

function assertIntegerOption(name: keyof typeof OPTION_LIMITS, value: number, minimum: number): void {
  if (!Number.isInteger(value) || value < minimum || value > OPTION_LIMITS[name]) {
    throw new Error(`${name} must be an integer between ${minimum} and ${OPTION_LIMITS[name]}`)
  }
}

function validateQuery(query: SearchQuery): void {
  if (typeof query.text !== 'string') throw new Error('query.text must be a string')
  if (query.limit !== undefined) assertIntegerOption('defaultLimit', query.limit, 1)
}

export class SearchOrchestrator {
  readonly #providers: readonly SearchProvider[]
  readonly #options: Required<OrchestratorOptions>

  constructor(providers: readonly SearchProvider[], options: OrchestratorOptions = {}) {
    assertIntegerOption('maxChars', options.maxChars ?? DEFAULT_OPTIONS.maxChars, 0)
    assertIntegerOption('defaultLimit', options.defaultLimit ?? DEFAULT_OPTIONS.defaultLimit, 1)
    assertIntegerOption('maxConcurrency', options.maxConcurrency ?? DEFAULT_OPTIONS.maxConcurrency, 1)
    assertIntegerOption('deadlineMs', options.deadlineMs ?? DEFAULT_OPTIONS.deadlineMs, 1)
    assertIntegerOption('maxTotalItems', options.maxTotalItems ?? DEFAULT_OPTIONS.maxTotalItems, 1)
    assertIntegerOption('maxDiagnostics', options.maxDiagnostics ?? DEFAULT_OPTIONS.maxDiagnostics, 1)
    this.#providers = providers
    this.#options = {
      maxChars: options.maxChars ?? DEFAULT_OPTIONS.maxChars,
      defaultLimit: options.defaultLimit ?? DEFAULT_OPTIONS.defaultLimit,
      maxConcurrency: options.maxConcurrency ?? DEFAULT_OPTIONS.maxConcurrency,
      deadlineMs: options.deadlineMs ?? DEFAULT_OPTIONS.deadlineMs,
      maxTotalItems: options.maxTotalItems ?? DEFAULT_OPTIONS.maxTotalItems,
      maxDiagnostics: options.maxDiagnostics ?? DEFAULT_OPTIONS.maxDiagnostics,
    }
  }

  async search(query: SearchQuery, context: SearchContext): Promise<SearchResponse> {
    validateQuery(query)
    const started = Date.now()
    const selected = this.#providers.filter(provider =>
      query.kinds === undefined || query.kinds.length === 0 || provider.kinds.some(kind => query.kinds?.includes(kind)),
    )

    const controller = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort(new Error(`search deadline after ${this.#options.deadlineMs}ms`))
    }, this.#options.deadlineMs)
    const signal = context.signal.aborted
      ? context.signal
      : AbortSignal.any([context.signal, controller.signal])
    const searchContext: SearchContext = {
      ...context,
      signal,
      deadlineMs: Math.max(0, this.#options.deadlineMs - (Date.now() - started)),
      maxTotalItems: this.#options.maxTotalItems,
      maxDiagnostics: this.#options.maxDiagnostics,
    }

    let results: Array<PromiseSettledResult<ProviderResult>>
    try {
      results = await mapConcurrent(selected, this.#options.maxConcurrency, provider =>
        raceWithSignal(provider.search(query, searchContext), signal),
      )
    } finally {
      clearTimeout(timer)
    }

    const items: SearchEvidence[] = []
    const diagnostics: ProviderDiagnostic[] = []
    for (let index = 0; index < results.length; index += 1) {
      const result = results[index]
      const provider = selected[index]
      if (provider === undefined || result === undefined) continue
      if (result.status === 'fulfilled') {
        for (const raw of result.value.items) {
          const validated = validateEvidence(raw)
          items.push(validated.item)
          if (validated.issues.length > 0) {
            diagnostics.push({
              level: 'warn',
              code: 'invalid_evidence',
              message: validated.issues.map(issue => issue.message).join('; '),
              provider: raw.provider,
              metadata: { issues: validated.issues },
            })
          }
        }
        diagnostics.push(...result.value.diagnostics)
      } else {
        diagnostics.push(providerFailureDiagnostic(provider, result.reason, context.signal.aborted, timedOut))
      }
    }

    if (timedOut) {
      diagnostics.push({
        level: 'warn',
        code: 'deadline_exceeded',
        message: `search deadline after ${this.#options.deadlineMs}ms`,
        provider: 'core',
        metadata: { deadlineMs: this.#options.deadlineMs },
      })
    } else if (context.signal.aborted) {
      diagnostics.push({
        level: 'info',
        code: 'aborted',
        message: 'search aborted by caller',
        provider: 'core',
      })
    }

    const observedItems = items.length
    const ranked = rankEvidence(dedupeEvidence(items))
    const itemBudgetExceeded = ranked.length > this.#options.maxTotalItems
    if (itemBudgetExceeded) {
      diagnostics.push({
        level: 'warn',
        code: 'items_budget_exceeded',
        message: `retained ${this.#options.maxTotalItems} of ${ranked.length} evidence items`,
        provider: 'core',
        metadata: { limit: this.#options.maxTotalItems, observed: ranked.length },
      })
    }
    const bounded = itemBudgetExceeded ? ranked.slice(0, this.#options.maxTotalItems) : ranked
    const limit = query.limit ?? this.#options.defaultLimit
    const limited = bounded.slice(0, limit)
    const budgeted = applyCharBudget(limited, this.#options.maxChars)
    const cappedDiagnostics = capDiagnostics(diagnostics, this.#options.maxDiagnostics)

    return {
      query,
      items: budgeted.items,
      diagnostics: cappedDiagnostics,
      truncated: budgeted.truncated || ranked.length > limit || itemBudgetExceeded || timedOut,
      stats: {
        candidates: observedItems,
        returned: budgeted.items.length,
        durationMs: Date.now() - started,
        providerCount: selected.length,
      },
    }
  }
}

function providerFailureDiagnostic(
  provider: SearchProvider,
  reason: unknown,
  callerAborted: boolean,
  timedOut: boolean,
): ProviderDiagnostic {
  if (reason instanceof ProviderError) {
    return {
      level: 'error',
      code: reason.code,
      message: reason.message,
      provider: reason.provider || provider.id,
      retryable: reason.retryable,
      metadata: { retryable: reason.retryable },
    }
  }
  if (callerAborted) {
    return { level: 'info', code: 'aborted', message: 'provider call aborted by caller', provider: provider.id }
  }
  if (timedOut) {
    return { level: 'warn', code: 'deadline_exceeded', message: 'provider call exceeded the search deadline', provider: provider.id }
  }
  return {
    level: 'error',
    code: 'provider_failed',
    message: reason instanceof Error ? reason.message : String(reason),
    provider: provider.id,
    retryable: false,
  }
}

function capDiagnostics(diagnostics: readonly ProviderDiagnostic[], maximum: number): ProviderDiagnostic[] {
  if (diagnostics.length <= maximum) return [...diagnostics]
  if (maximum === 1) {
    return [{
      level: 'warn',
      code: 'diagnostics_budget_exceeded',
      message: `retained 1 of ${diagnostics.length} diagnostics`,
      provider: 'core',
      metadata: { limit: 1, observed: diagnostics.length },
    }]
  }
  return [
    ...diagnostics.slice(0, maximum - 1),
    {
      level: 'warn',
      code: 'diagnostics_budget_exceeded',
      message: `retained ${maximum} of ${diagnostics.length} diagnostics`,
      provider: 'core',
      metadata: { limit: maximum, observed: diagnostics.length },
    },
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

async function mapConcurrent<T, R>(
  items: readonly T[],
  concurrency: number,
  run: (item: T) => Promise<R>,
): Promise<Array<PromiseSettledResult<R>>> {
  const results = new Array<PromiseSettledResult<R>>(items.length)
  let next = 0
  const workers = Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, async () => {
    while (next < items.length) {
      const index = next
      next += 1
      const item = items[index]
      if (item === undefined) continue
      try {
        const value = await run(item)
        results[index] = { status: 'fulfilled', value }
      } catch (reason) {
        results[index] = { status: 'rejected', reason }
      }
    }
  })
  await Promise.all(workers)
  return results
}

export type { ProviderResult }
