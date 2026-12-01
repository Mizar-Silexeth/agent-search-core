import { canonicalUrl, stableId } from '../../util.js'
import type {
  EvidenceCitation,
  ProviderDiagnostic,
  ProviderResult,
  SearchContext,
  SearchEvidence,
  SearchProvider,
  SearchQuery,
} from '../../types.js'

export const GITHUB_PROVIDER_ID = 'github'
export const DEFAULT_GITHUB_PROVIDER_ID = GITHUB_PROVIDER_ID

const DEFAULT_BASE_URL = 'https://api.github.com'
const DEFAULT_TIMEOUT_MS = 10_000
const DEFAULT_MAX_RESPONSE_BYTES = 2_000_000
const DEFAULT_LIMIT = 10
const MAX_QUERY_LENGTH = 256
const GITHUB_API_VERSION = '2026-03-10'

export interface GithubProviderOptions {
  /** Base URL for the GitHub REST API. Useful for enterprise instances and local tests. */
  readonly baseUrl?: string
  /** Alias for baseUrl, matching providers that expose a single endpoint option. */
  readonly endpoint?: string
  /** Explicit token. An empty string disables authentication for this provider instance. */
  readonly token?: string
  readonly timeoutMs?: number
  readonly maxResponseBytes?: number
  readonly fetch?: typeof fetch
  readonly userAgent?: string
}

interface ResolvedSettings {
  readonly baseUrl: string
  readonly token: string | undefined
  readonly timeoutMs: number
  readonly maxResponseBytes: number
  readonly fetch: typeof fetch
  readonly userAgent: string
}

interface SearchEnvelope {
  readonly totalCount: number
  readonly incompleteResults: boolean
  readonly items: readonly unknown[]
}

interface BuiltFilters {
  readonly languages: readonly string[]
  readonly since: string | undefined
  readonly until: string | undefined
}

type SearchEndpoint = 'repositories' | 'issues' | 'code'

interface RequestFailure {
  readonly code: string
  readonly message: string
  readonly metadata: Readonly<Record<string, unknown>>
}

class GithubRequestError extends Error {
  readonly code: string
  readonly metadata: Readonly<Record<string, unknown>>

  constructor(code: string, message: string, metadata: Readonly<Record<string, unknown>> = {}) {
    super(message)
    this.name = 'GithubRequestError'
    this.code = code
    this.metadata = metadata
  }
}

/** Create a GitHub REST search provider with no third-party runtime dependencies. */
export function createGithubProvider(options: GithubProviderOptions = {}): SearchProvider {
  return {
    id: GITHUB_PROVIDER_ID,
    kinds: ['github'],
    async search(query: SearchQuery, context: SearchContext): Promise<ProviderResult> {
      const started = Date.now()
      const diagnostics: ProviderDiagnostic[] = []

      let settings: ResolvedSettings
      try {
        settings = resolveSettings(options, context)
      } catch (error) {
        return {
          items: [],
          diagnostics: [diagnostic('error', 'github_invalid_config', errorMessage(error), {}, Date.now() - started)],
        }
      }

      const text = query.text.trim()
      if (text.length === 0) {
        return {
          items: [],
          diagnostics: [diagnostic('warn', 'github_empty_query', 'GitHub search query is empty.', {}, Date.now() - started)],
        }
      }
      if (text.length > MAX_QUERY_LENGTH) {
        return {
          items: [],
          diagnostics: [diagnostic(
            'warn',
            'github_query_too_long',
            `GitHub search query exceeds ${MAX_QUERY_LENGTH} characters.`,
            { length: text.length },
            Date.now() - started,
          )],
        }
      }

      const filters = buildFilters(query, context, diagnostics)
      const limit = clampInteger(query.limit, DEFAULT_LIMIT, 1, 100)
      const includeContent = query.filters?.includeContent === true
      const requests: Array<{ endpoint: SearchEndpoint; query: string }> = [
        { endpoint: 'repositories', query: withFilters(text, filters, 'pushed') },
        { endpoint: 'issues', query: withFilters(text, filters, 'updated') },
      ]

      if (settings.token === undefined) {
        diagnostics.push(diagnostic(
          'info',
          'github_code_search_skipped',
          'GitHub code search was skipped because GITHUB_TOKEN is not configured.',
        ))
      } else {
        if (filters.since !== undefined || filters.until !== undefined) {
          diagnostics.push(diagnostic(
            'warn',
            'github_code_date_filter_unsupported',
            'GitHub code search does not support pushed/updated date qualifiers; date filters were not applied to code results.',
          ))
        }
        requests.push({ endpoint: 'code', query: withFilters(text, filters, undefined) })
      }

      const settled = await Promise.allSettled(requests.map(request => requestSearch(
        settings,
        request.endpoint,
        request.query,
        limit,
        context.signal,
      )))

      const items: SearchEvidence[] = []
      let successfulRequests = 0
      let totalMatches = 0

      for (let index = 0; index < settled.length; index += 1) {
        const result = settled[index]
        const request = requests[index]
        if (request === undefined) continue

        if (result?.status === 'rejected') {
          const failure = toRequestFailure(result.reason, request.endpoint)
          diagnostics.push(diagnostic(
            'error',
            failure.code,
            failure.message,
            failure.metadata,
            Date.now() - started,
          ))
          continue
        }
        if (result?.status !== 'fulfilled') continue

        successfulRequests += 1
        totalMatches += result.value.totalCount
        if (result.value.incompleteResults) {
          diagnostics.push(diagnostic(
            'warn',
            'github_incomplete_results',
            `GitHub ${request.endpoint} search returned incomplete results.`,
            { endpoint: request.endpoint, totalCount: result.value.totalCount },
            Date.now() - started,
          ))
        }

        const normalized = normalizeItems(result.value.items, request.endpoint, query, includeContent, diagnostics)
        items.push(...normalized)
      }

      if (successfulRequests > 0 && totalMatches === 0) {
        diagnostics.push(diagnostic(
          'info',
          'github_empty_results',
          'GitHub search returned no matching repositories, issues, or code.',
          { successfulRequests },
          Date.now() - started,
        ))
      }

      items.sort((left, right) => right.score - left.score || left.title.localeCompare(right.title))
      return { items: items.slice(0, limit), diagnostics }
    },
  }
}

function resolveSettings(options: GithubProviderOptions, context: SearchContext): ResolvedSettings {
  const baseUrl = normalizeBaseUrl(
    options.baseUrl
      ?? options.endpoint
      ?? stringConfig(context.config.githubBaseUrl)
      ?? stringConfig(context.config.githubEndpoint)
      ?? DEFAULT_BASE_URL,
  )
  const configuredToken = options.token !== undefined
    ? options.token
    : stringConfig(context.config.githubToken) ?? process.env.GITHUB_TOKEN
  const token = configuredToken?.trim() === '' || configuredToken === undefined
    ? undefined
    : configuredToken.trim()

  const configuredFetch = options.fetch
    ?? (typeof context.config.githubFetch === 'function' ? context.config.githubFetch as typeof fetch : globalThis.fetch)

  return {
    baseUrl,
    token,
    timeoutMs: clampInteger(
      options.timeoutMs ?? numberConfig(context.config.githubTimeoutMs),
      DEFAULT_TIMEOUT_MS,
      1,
      120_000,
    ),
    maxResponseBytes: clampInteger(
      options.maxResponseBytes ?? numberConfig(context.config.githubMaxResponseBytes),
      DEFAULT_MAX_RESPONSE_BYTES,
      1,
      20_000_000,
    ),
    fetch: configuredFetch,
    userAgent: options.userAgent
      ?? stringConfig(context.config.githubUserAgent)
      ?? 'agent-search-core/github-provider',
  }
}

function normalizeBaseUrl(value: string): string {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new GithubRequestError('github_invalid_config', 'GitHub base URL is not a valid URL.')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new GithubRequestError('github_invalid_config', 'GitHub base URL must use http or https.')
  }
  if (url.username !== '' || url.password !== '') {
    throw new GithubRequestError('github_invalid_config', 'GitHub base URL must not contain credentials.')
  }
  url.search = ''
  url.hash = ''
  return url.toString().replace(/\/+$/, '')
}

function buildFilters(query: SearchQuery, context: SearchContext, diagnostics: ProviderDiagnostic[]): BuiltFilters {
  const filters = query.filters
  const languages: string[] = []
  if (filters?.languages !== undefined) {
    if (!Array.isArray(filters.languages)) {
      diagnostics.push(diagnostic('warn', 'github_invalid_filter', 'GitHub languages filter must be an array.'))
    } else {
      for (const language of filters.languages) {
        if (typeof language !== 'string' || !/^[A-Za-z0-9._+-]+$/.test(language.trim())) {
          diagnostics.push(diagnostic('warn', 'github_invalid_filter', 'GitHub provider skipped an invalid language filter.', {
            language: typeof language === 'string' ? language.slice(0, 80) : typeof language,
          }))
          continue
        }
        languages.push(language.trim())
      }
    }
  }

  let since = normalizeDateFilter(filters?.since, 'since', diagnostics)
  const until = normalizeDateFilter(filters?.until, 'until', diagnostics)
  const maxAgeDays = filters?.maxAgeDays
  if (typeof maxAgeDays === 'number' && Number.isFinite(maxAgeDays) && maxAgeDays > 0) {
    const derived = new Date(context.now.getTime() - maxAgeDays * 86_400_000)
    if (Number.isFinite(derived.getTime())) {
      const derivedDate = derived.toISOString().slice(0, 10)
      since = since === undefined || derivedDate > since ? derivedDate : since
    }
  }

  if (since !== undefined && until !== undefined && since > until) {
    diagnostics.push(diagnostic('warn', 'github_invalid_filter', 'GitHub since date is after until date; both date filters were skipped.'))
    return { languages, since: undefined, until: undefined }
  }

  return { languages, since, until }
}

function normalizeDateFilter(value: unknown, name: string, diagnostics: ProviderDiagnostic[]): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.trim() === '') {
    diagnostics.push(diagnostic('warn', 'github_invalid_filter', `GitHub ${name} filter must be an ISO date string.`))
    return undefined
  }
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) {
    diagnostics.push(diagnostic('warn', 'github_invalid_filter', `GitHub ${name} filter is not a valid date.`, { value: value.slice(0, 80) }))
    return undefined
  }
  return date.toISOString().slice(0, 10)
}

function withFilters(text: string, filters: BuiltFilters, dateQualifier: 'pushed' | 'updated' | undefined): string {
  let query = text
  for (const language of filters.languages) query += ` language:${language}`
  if (dateQualifier !== undefined && filters.since !== undefined) query += ` ${dateQualifier}:>=${filters.since}`
  if (dateQualifier !== undefined && filters.until !== undefined) query += ` ${dateQualifier}:<=${filters.until}`
  return query
}

async function requestSearch(
  settings: ResolvedSettings,
  endpoint: SearchEndpoint,
  query: string,
  limit: number,
  signal: AbortSignal,
): Promise<SearchEnvelope> {
  const url = new URL(`${settings.baseUrl}/search/${endpoint}`)
  url.searchParams.set('q', query)
  url.searchParams.set('per_page', String(limit))
  url.searchParams.set('page', '1')

  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json, application/vnd.github.text-match+json',
    'X-GitHub-Api-Version': GITHUB_API_VERSION,
    'User-Agent': settings.userAgent,
  }
  if (settings.token !== undefined) headers.Authorization = `Bearer ${settings.token}`

  const controller = new AbortController()
  let timedOut = false
  const timeout = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, settings.timeoutMs)
  const requestSignal = AbortSignal.any([signal, controller.signal])

  try {
    const response = await settings.fetch(url, {
      method: 'GET',
      headers,
      signal: requestSignal,
    })
    const body = await readBodyLimited(response, settings.maxResponseBytes)

    if (!response.ok) {
      const upstreamMessage = readUpstreamMessage(body)
      const retryAfter = response.headers.get('retry-after')
      throw new GithubRequestError(
        `github_http_${response.status}`,
        upstreamMessage === undefined
          ? `GitHub ${endpoint} search failed with HTTP ${response.status}.`
          : `GitHub ${endpoint} search failed with HTTP ${response.status}: ${truncate(upstreamMessage, 300)}`,
        {
          endpoint,
          status: response.status,
          ...(retryAfter === null ? {} : { retryAfter }),
        },
      )
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(body)
    } catch {
      throw new GithubRequestError(
        'github_malformed_response',
        `GitHub ${endpoint} search returned invalid JSON.`,
        { endpoint },
      )
    }
    return parseEnvelope(parsed, endpoint)
  } catch (error) {
    if (error instanceof GithubRequestError) throw error
    if (signal.aborted) {
      throw new GithubRequestError('github_aborted', `GitHub ${endpoint} search was aborted.`, { endpoint })
    }
    if (timedOut) {
      throw new GithubRequestError('github_timeout', `GitHub ${endpoint} search exceeded ${settings.timeoutMs}ms.`, {
        endpoint,
        timeoutMs: settings.timeoutMs,
      })
    }
    throw new GithubRequestError(
      'github_network_error',
      `GitHub ${endpoint} search failed: ${errorMessage(error)}`,
      { endpoint },
    )
  } finally {
    clearTimeout(timeout)
  }
}

async function readBodyLimited(response: Response, maxBytes: number): Promise<string> {
  const declaredLength = Number(response.headers.get('content-length'))
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    await response.body?.cancel().catch(() => undefined)
    throw new GithubRequestError('github_response_too_large', 'GitHub response exceeded the configured byte limit.', {
      status: response.status,
      maxBytes,
    })
  }

  if (response.body === null) {
    const body = await response.text()
    if (Buffer.byteLength(body, 'utf8') > maxBytes) {
      throw new GithubRequestError('github_response_too_large', 'GitHub response exceeded the configured byte limit.', {
        status: response.status,
        maxBytes,
      })
    }
    return body
  }

  const reader = response.body.getReader()
  const chunks: Buffer[] = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (value === undefined) continue
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined)
      throw new GithubRequestError('github_response_too_large', 'GitHub response exceeded the configured byte limit.', {
        status: response.status,
        maxBytes,
      })
    }
    chunks.push(Buffer.from(value))
  }
  return Buffer.concat(chunks, total).toString('utf8')
}

function parseEnvelope(value: unknown, endpoint: SearchEndpoint): SearchEnvelope {
  const object = asObject(value)
  if (object === undefined || !Array.isArray(object.items)) {
    throw new GithubRequestError(
      'github_malformed_response',
      `GitHub ${endpoint} search response is missing an items array.`,
      { endpoint },
    )
  }
  const totalCount = numberValue(object.total_count)
  if (totalCount === undefined || totalCount < 0) {
    throw new GithubRequestError(
      'github_malformed_response',
      `GitHub ${endpoint} search response has an invalid total_count.`,
      { endpoint },
    )
  }
  return {
    totalCount,
    incompleteResults: booleanValue(object.incomplete_results) ?? false,
    items: object.items,
  }
}

function normalizeItems(
  values: readonly unknown[],
  endpoint: SearchEndpoint,
  query: SearchQuery,
  includeContent: boolean,
  diagnostics: ProviderDiagnostic[],
): SearchEvidence[] {
  const items: SearchEvidence[] = []
  let malformed = 0
  for (let index = 0; index < values.length; index += 1) {
    const value = values[index]
    const object = asObject(value)
    if (object === undefined) {
      malformed += 1
      continue
    }
    const normalized = endpoint === 'repositories'
      ? normalizeRepository(object, index, query.text, includeContent)
      : endpoint === 'issues'
        ? normalizeIssue(object, index, includeContent)
        : normalizeCode(object, index, includeContent)
    if (normalized === undefined) malformed += 1
    else items.push(normalized)
  }
  if (malformed > 0) {
    diagnostics.push(diagnostic(
      'warn',
      'github_malformed_items',
      `GitHub ${endpoint} search returned ${malformed} malformed item(s) that were skipped.`,
      { endpoint, malformed },
    ))
  }
  return items
}

function normalizeRepository(value: Record<string, unknown>, index: number, query: string, includeContent: boolean): SearchEvidence | undefined {
  const fullName = stringValue(value.full_name)
  const url = httpUrl(stringValue(value.html_url))
  if (fullName === undefined || url === undefined) return undefined

  const name = stringValue(value.name) ?? fullName.split('/').at(-1) ?? fullName
  const description = stringValue(value.description)
  const owner = stringValue(asObject(value.owner)?.login)
  const pushedAt = dateValue(value.pushed_at)
  const updatedAt = dateValue(value.updated_at)
  const createdAt = dateValue(value.created_at)
  const exactName = name.toLowerCase() === query.trim().toLowerCase()
    || fullName.toLowerCase() === query.trim().toLowerCase()
  const snippet = description === undefined
    ? `GitHub repository ${fullName}`
    : snippetFrom(description, `GitHub repository ${fullName}`)
  const citations: EvidenceCitation[] = description === undefined || description === ''
    ? []
    : [citation(description, 'repository description')]

  return {
    id: stableId(GITHUB_PROVIDER_ID, `repo:${fullName.toLowerCase()}`),
    provider: GITHUB_PROVIDER_ID,
    kind: 'github',
    title: fullName,
    url,
    snippet,
    ...(includeContent && description !== undefined ? { content: description } : {}),
    ...(pushedAt === undefined ? {} : { publishedAt: pushedAt }),
    score: 1_000 - index + (exactName ? 1_000 : 0),
    citations,
    metadata: {
      resourceType: 'repository',
      name,
      fullName,
      ...(owner === undefined ? {} : { owner }),
      ...(stringValue(value.language) === undefined ? {} : { language: value.language }),
      ...(numberValue(value.stargazers_count) === undefined ? {} : { stars: value.stargazers_count }),
      ...(numberValue(value.forks_count) === undefined ? {} : { forks: value.forks_count }),
      ...(numberValue(value.open_issues_count) === undefined ? {} : { openIssues: value.open_issues_count }),
      ...(booleanValue(value.private) === undefined ? {} : { private: value.private }),
      ...(booleanValue(value.fork) === undefined ? {} : { fork: value.fork }),
      ...(booleanValue(value.archived) === undefined ? {} : { archived: value.archived }),
      ...(createdAt === undefined ? {} : { createdAt }),
      ...(updatedAt === undefined ? {} : { updatedAt }),
    },
  }
}

function normalizeIssue(value: Record<string, unknown>, index: number, includeContent: boolean): SearchEvidence | undefined {
  const title = stringValue(value.title)
  const url = httpUrl(stringValue(value.html_url))
  if (title === undefined || url === undefined) return undefined

  const body = stringValue(value.body)
  const match = firstTextMatch(value.text_matches, 'body')
  const snippetSource = match?.fragment ?? body
  const fallback = typeof value.number === 'number' ? `GitHub issue #${value.number}` : 'GitHub issue'
  const snippet = snippetFrom(snippetSource, fallback)
  const createdAt = dateValue(value.created_at)
  const updatedAt = dateValue(value.updated_at)
  const author = stringValue(asObject(value.user)?.login)
  const labels = Array.isArray(value.labels)
    ? value.labels.map(label => stringValue(asObject(label)?.name)).filter((label): label is string => label !== undefined)
    : []
  const citations: EvidenceCitation[] = []
  if (includeContent && body !== undefined && body !== '') {
    citations.push(citation(body, 'issue body'))
    const fragment = match?.fragment
    if (fragment !== undefined && fragment !== '') {
      const start = body.indexOf(fragment)
      if (start !== -1) {
        citations.push({
          quote: fragment,
          start,
          end: start + fragment.length,
          locator: 'issue body text match',
        })
      }
    }
  }

  return {
    id: stableId(GITHUB_PROVIDER_ID, `issue:${url}`),
    provider: GITHUB_PROVIDER_ID,
    kind: 'github',
    title,
    url,
    snippet,
    ...(includeContent && body !== undefined ? { content: body } : {}),
    ...(createdAt === undefined ? {} : { publishedAt: createdAt }),
    ...(author === undefined ? {} : { author }),
    score: 800 - index,
    citations,
    metadata: {
      resourceType: asObject(value.pull_request) === undefined ? 'issue' : 'pull_request',
      ...(numberValue(value.number) === undefined ? {} : { number: value.number }),
      ...(stringValue(value.state) === undefined ? {} : { state: value.state }),
      ...(numberValue(value.comments) === undefined ? {} : { comments: value.comments }),
      ...(labels.length === 0 ? {} : { labels }),
      ...(updatedAt === undefined ? {} : { updatedAt }),
    },
  }
}

function normalizeCode(value: Record<string, unknown>, index: number, includeContent: boolean): SearchEvidence | undefined {
  const path = stringValue(value.path)
  const url = httpUrl(stringValue(value.html_url))
  if (path === undefined || url === undefined) return undefined

  const repository = asObject(value.repository)
  const fullName = stringValue(repository?.full_name)
  const match = firstTextMatch(value.text_matches)
  const fragment = match?.fragment
  const title = fullName === undefined ? path : `${fullName}/${path}`
  const repositoryOwner = stringValue(asObject(repository?.owner)?.login)
  const citations: EvidenceCitation[] = fragment === undefined || fragment === ''
    ? []
    : [citation(fragment, `${path}:${match?.locator ?? 'text match'}`)]

  return {
    id: stableId(GITHUB_PROVIDER_ID, `code:${url}`),
    provider: GITHUB_PROVIDER_ID,
    kind: 'github',
    title,
    url,
    snippet: snippetFrom(fragment, `GitHub code match in ${path}`),
    ...(includeContent && fragment !== undefined ? { content: fragment } : {}),
    score: 600 - index,
    citations,
    metadata: {
      resourceType: 'code',
      path,
      ...(stringValue(value.name) === undefined ? {} : { name: value.name }),
      ...(stringValue(value.sha) === undefined ? {} : { sha: value.sha }),
      ...(fullName === undefined ? {} : { repository: fullName }),
      ...(repositoryOwner === undefined ? {} : { repositoryOwner }),
      ...(match?.property === undefined ? {} : { matchProperty: match.property }),
    },
  }
}

function firstTextMatch(value: unknown, preferredProperty?: string): { fragment: string; property?: string; locator: string } | undefined {
  if (!Array.isArray(value)) return undefined
  const matches = value.map(asObject).filter((item): item is Record<string, unknown> => item !== undefined)
  const selected = preferredProperty === undefined
    ? matches[0]
    : matches.find(item => item.property === preferredProperty)
  if (selected === undefined) return undefined
  const fragment = stringValue(selected.fragment)
  if (fragment === undefined) return undefined
  const property = stringValue(selected.property)
  return {
    fragment,
    ...(property === undefined ? {} : { property }),
    locator: property === undefined ? 'text match' : `${property} text match`,
  }
}

function citation(source: string, locator: string, start = 0): EvidenceCitation {
  const quote = source.slice(start, start + 280)
  return {
    quote,
    start,
    end: start + quote.length,
    locator,
  }
}

function snippetFrom(source: string | undefined, fallback: string, max = 280): string {
  if (source === undefined) return fallback
  const normalized = collapseWhitespace(source)
  if (normalized === '') return fallback
  return normalized.length <= max ? normalized : `${normalized.slice(0, max - 1)}…`
}

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

function readUpstreamMessage(body: string): string | undefined {
  try {
    return stringValue(asObject(JSON.parse(body))?.message)
  } catch {
    return undefined
  }
}

function toRequestFailure(reason: unknown, endpoint: SearchEndpoint): RequestFailure {
  if (reason instanceof GithubRequestError) {
    return { code: reason.code, message: reason.message, metadata: reason.metadata }
  }
  return {
    code: 'github_provider_failed',
    message: `GitHub ${endpoint} search failed: ${errorMessage(reason)}`,
    metadata: { endpoint },
  }
}

function diagnostic(
  level: ProviderDiagnostic['level'],
  code: string,
  message: string,
  metadata: Readonly<Record<string, unknown>> = {},
  durationMs?: number,
): ProviderDiagnostic {
  return {
    level,
    code,
    message,
    provider: GITHUB_PROVIDER_ID,
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(Object.keys(metadata).length === 0 ? {} : { metadata }),
  }
}

function asObject(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function numberValue(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function booleanValue(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined
}

function dateValue(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const date = new Date(value)
  return Number.isFinite(date.getTime()) ? value : undefined
}

function httpUrl(value: string | undefined): string | undefined {
  return value === undefined ? undefined : canonicalUrl(value)
}

function stringConfig(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined
}

function numberConfig(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function clampInteger(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.floor(value)))
}

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
