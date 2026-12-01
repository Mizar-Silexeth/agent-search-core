import { ProviderError } from '../../types.js'
import type {
  ProviderDiagnostic,
  ProviderResult,
  SearchContext,
  SearchEvidence,
  SearchProvider,
  SearchQuery,
} from '../../types.js'
import { fetchNpmJson } from './client.js'
import { parseNpmSearchPayload } from './normalize.js'

export const NPM_PROVIDER_ID = 'npm'
export const DEFAULT_NPM_PROVIDER_ID = NPM_PROVIDER_ID
export const DEFAULT_NPM_SEARCH_ENDPOINT = 'https://registry.npmjs.org/-/v1/search'

export interface NpmProviderOptions {
  readonly endpoint?: string
  readonly timeoutMs?: number
  readonly maxResponseBytes?: number
  readonly userAgent?: string
  readonly defaultLimit?: number
}

interface ResolvedNpmProviderOptions {
  readonly endpoint: string
  readonly timeoutMs: number
  readonly maxResponseBytes: number
  readonly userAgent: string
  readonly defaultLimit: number
}

export function createNpmProvider(options: NpmProviderOptions = {}): SearchProvider {
  const resolved = resolveOptions(options)

  return {
    id: NPM_PROVIDER_ID,
    kinds: ['npm'],
    async search(query: SearchQuery, context: SearchContext): Promise<ProviderResult> {
      const started = Date.now()
      const text = query.text.trim()
      if (text.length === 0) {
        return {
          items: [],
          diagnostics: [{
            level: 'warn',
            code: 'npm_empty_query',
            message: 'npm search query is empty',
            provider: NPM_PROVIDER_ID,
            durationMs: Date.now() - started,
          }],
        }
      }

      const limit = normalizeLimit(query.limit, resolved.defaultLimit)
      const url = new URL(resolved.endpoint)
      url.searchParams.set('text', text)
      url.searchParams.set('size', String(limit))

      let payload: unknown
      try {
        payload = await fetchNpmJson(url.toString(), {
          signal: context.signal,
          timeoutMs: resolved.timeoutMs,
          maxResponseBytes: resolved.maxResponseBytes,
          userAgent: resolved.userAgent,
        })
      } catch (error) {
        return {
          items: [],
          diagnostics: [errorDiagnostic(error, Date.now() - started)],
        }
      }

      let parsed: ReturnType<typeof parseNpmSearchPayload>
      try {
        parsed = parseNpmSearchPayload(payload)
      } catch (error) {
        return {
          items: [],
          diagnostics: [errorDiagnostic(error, Date.now() - started)],
        }
      }

      const diagnostics: ProviderDiagnostic[] = [...parsed.diagnostics]
      const filtered = applyFilters(parsed.items, query, context.now, diagnostics)
      if (query.filters?.includeContent === true) {
        diagnostics.push({
          level: 'info',
          code: 'npm_content_unavailable',
          message: 'npm search results do not include package README content',
          provider: NPM_PROVIDER_ID,
        })
      }
      if (filtered.items.length === 0) {
        diagnostics.push({
          level: 'info',
          code: 'npm_empty_results',
          message: 'npm registry returned no matching packages after filtering',
          provider: NPM_PROVIDER_ID,
          ...(parsed.total === undefined ? {} : { metadata: { total: parsed.total } }),
        })
      }

      return {
        items: filtered.items,
        diagnostics: diagnostics.map(diagnostic => ({
          ...diagnostic,
          durationMs: diagnostic.durationMs ?? Date.now() - started,
        })),
      }
    },
  }
}

function resolveOptions(options: NpmProviderOptions): ResolvedNpmProviderOptions {
  const endpoint = options.endpoint ?? DEFAULT_NPM_SEARCH_ENDPOINT
  assertHttpUrl(endpoint, 'endpoint')
  const timeoutMs = options.timeoutMs ?? 10_000
  const maxResponseBytes = options.maxResponseBytes ?? 2_000_000
  const defaultLimit = options.defaultLimit ?? 20
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) throw new TypeError('timeoutMs must be positive')
  if (!Number.isFinite(maxResponseBytes) || maxResponseBytes <= 0) {
    throw new TypeError('maxResponseBytes must be positive')
  }
  if (!Number.isInteger(defaultLimit) || defaultLimit < 1 || defaultLimit > 250) {
    throw new TypeError('defaultLimit must be an integer between 1 and 250')
  }
  return {
    endpoint,
    timeoutMs,
    maxResponseBytes,
    userAgent: options.userAgent ?? 'agent-search-core/0.0.1',
    defaultLimit,
  }
}

function assertHttpUrl(value: string, label: string): void {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new TypeError(`${label} must be an absolute URL`)
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new TypeError(`${label} must use http or https`)
  }
}

function normalizeLimit(value: number | undefined, fallback: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback
  return Math.min(250, Math.max(1, Math.floor(value)))
}

function errorDiagnostic(error: unknown, durationMs: number): ProviderDiagnostic {
  if (error instanceof ProviderError) {
    return {
      level: 'error',
      code: error.code,
      message: error.message,
      provider: NPM_PROVIDER_ID,
      durationMs,
      metadata: { retryable: error.retryable },
    }
  }
  return {
    level: 'error',
    code: 'npm_internal_error',
    message: error instanceof Error ? error.message : String(error),
    provider: NPM_PROVIDER_ID,
    durationMs,
  }
}

function applyFilters(
  items: readonly SearchEvidence[],
  query: SearchQuery,
  now: Date,
  diagnostics: ProviderDiagnostic[],
): { items: SearchEvidence[] } {
  const filters = query.filters
  if (filters === undefined) return { items: [...items] }

  const since = parseFilterDate(filters.since, 'since', diagnostics)
  const until = parseFilterDate(filters.until, 'until', diagnostics)
  let cutoff: number | undefined
  if (filters.maxAgeDays !== undefined) {
    if (Number.isFinite(filters.maxAgeDays) && filters.maxAgeDays >= 0) {
      cutoff = now.getTime() - filters.maxAgeDays * 86_400_000
    } else {
      diagnostics.push({
        level: 'warn',
        code: 'npm_invalid_filter',
        message: 'Ignored invalid maxAgeDays filter',
        provider: NPM_PROVIDER_ID,
        metadata: { filter: 'maxAgeDays' },
      })
    }
  }

  if (since === undefined && until === undefined && cutoff === undefined) return { items: [...items] }

  const filtered = items.filter(item => {
    if (item.publishedAt === undefined) return false
    const timestamp = Date.parse(item.publishedAt)
    if (!Number.isFinite(timestamp)) return false
    if (since !== undefined && timestamp < since) return false
    if (until !== undefined && timestamp > until) return false
    if (cutoff !== undefined && timestamp < cutoff) return false
    return true
  })

  const excluded = items.length - filtered.length
  if (excluded > 0) {
    diagnostics.push({
      level: 'info',
      code: 'npm_filtered_results',
      message: `Excluded ${excluded} npm packages that did not match date filters`,
      provider: NPM_PROVIDER_ID,
      metadata: { excluded },
    })
  }
  return { items: filtered }
}

function parseFilterDate(
  value: string | undefined,
  label: string,
  diagnostics: ProviderDiagnostic[],
): number | undefined {
  if (value === undefined) return undefined
  const timestamp = Date.parse(value)
  if (Number.isFinite(timestamp)) return timestamp
  diagnostics.push({
    level: 'warn',
    code: 'npm_invalid_filter',
    message: `Ignored invalid ${label} filter`,
    provider: NPM_PROVIDER_ID,
    metadata: { filter: label },
  })
  return undefined
}
