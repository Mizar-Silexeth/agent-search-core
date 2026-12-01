import type {
  EvidenceCitation,
  ProviderDiagnostic,
  ProviderResult,
  SearchContext,
  SearchEvidence,
  SearchProvider,
  SearchQuery,
} from '../../types.js'
import { canonicalUrl, stableId } from '../../util.js'
import { FeedParseError, parseFeed, type NormalizedFeedItem } from './feed.js'

export const DEFAULT_NEWS_PROVIDER_ID = 'news'
export const NEWS_PROVIDER_ID = DEFAULT_NEWS_PROVIDER_ID

export interface NewsFeedConfig {
  readonly url: string
  readonly title?: string
}

export type NewsFeedInput = string | NewsFeedConfig

export interface NewsProviderOptions {
  readonly id?: string
  readonly feeds?: readonly NewsFeedInput[]
  readonly timeoutMs?: number
  readonly maxResponseBytes?: number
  readonly maxFeeds?: number
  readonly maxRedirects?: number
  readonly userAgent?: string
}

interface ResolvedSettings {
  readonly id: string
  readonly feeds: readonly NewsFeedConfig[]
  readonly timeoutMs: number
  readonly maxResponseBytes: number
  readonly maxFeeds: number
  readonly maxRedirects: number
  readonly userAgent: string
}

interface FetchSuccess {
  readonly ok: true
  readonly xml: string
  readonly responseUrl: string
}

interface FetchFailure {
  readonly ok: false
  readonly diagnostic: ProviderDiagnostic
}

type FetchOutcome = FetchSuccess | FetchFailure

class ResponseTooLargeError extends Error {
  constructor(readonly limit: number) {
    super(`Feed response exceeds ${limit} bytes`)
    this.name = 'ResponseTooLargeError'
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function boundedInteger(value: unknown, fallback: number, minimum: number, maximum: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(maximum, Math.max(minimum, Math.floor(value)))
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function diagnostic(
  provider: string,
  level: ProviderDiagnostic['level'],
  code: string,
  message: string,
  metadata?: Readonly<Record<string, unknown>>,
): ProviderDiagnostic {
  return {
    level,
    code,
    message,
    provider,
    ...(metadata === undefined ? {} : { metadata }),
  }
}

function parseFeeds(value: unknown): { feeds: NewsFeedConfig[]; invalid: number } {
  if (value === undefined) return { feeds: [], invalid: 0 }
  if (!Array.isArray(value)) return { feeds: [], invalid: 1 }
  const feeds: NewsFeedConfig[] = []
  let invalid = 0
  for (const entry of value) {
    if (typeof entry === 'string') {
      feeds.push({ url: entry })
      continue
    }
    if (!isRecord(entry)) {
      invalid += 1
      continue
    }
    const url = entry.url ?? entry.href
    if (typeof url !== 'string' || url.trim() === '') {
      invalid += 1
      continue
    }
    const title = entry.title ?? entry.name
    feeds.push({
      url: url.trim(),
      ...(typeof title === 'string' && title.trim() !== '' ? { title: title.trim() } : {}),
    })
  }
  return { feeds, invalid }
}

function resolveSettings(options: NewsProviderOptions, context: SearchContext): {
  settings: ResolvedSettings
  diagnostics: ProviderDiagnostic[]
} {
  const id = options.id ?? DEFAULT_NEWS_PROVIDER_ID
  const nested = isRecord(context.config.news) ? context.config.news : undefined
  const config: Record<string, unknown> = { ...context.config, ...(nested ?? {}) }
  const feedsValue = config.feeds ?? config.feedUrls ?? options.feeds
  const parsedFeeds = parseFeeds(feedsValue)
  const maxFeeds = boundedInteger(config.maxFeeds ?? options.maxFeeds, 20, 1, 100)
  const diagnostics: ProviderDiagnostic[] = []
  if (parsedFeeds.invalid > 0) {
    diagnostics.push(diagnostic(id, 'warn', 'invalid_feed_config', `Ignored ${parsedFeeds.invalid} invalid feed configuration entries`))
  }
  if (parsedFeeds.feeds.length > maxFeeds) {
    diagnostics.push(diagnostic(id, 'warn', 'feed_limit', `Configured ${parsedFeeds.feeds.length} feeds; only the first ${maxFeeds} will be fetched`, {
      configured: parsedFeeds.feeds.length,
      fetched: maxFeeds,
    }))
  }
  const feeds = parsedFeeds.feeds.slice(0, maxFeeds)
  return {
    settings: {
      id,
      feeds,
      timeoutMs: boundedInteger(config.timeoutMs ?? options.timeoutMs, 10_000, 1, 120_000),
      maxResponseBytes: boundedInteger(config.maxResponseBytes ?? options.maxResponseBytes, 2_000_000, 1_024, 20_000_000),
      maxFeeds,
      maxRedirects: boundedInteger(config.maxRedirects ?? options.maxRedirects, 5, 0, 20),
      userAgent: typeof config.userAgent === 'string' && config.userAgent.trim() !== ''
        ? config.userAgent.trim()
        : options.userAgent ?? 'agent-search-core-news/0.1',
    },
    diagnostics,
  }
}

async function cancelBody(body: ReadableStream<Uint8Array> | null): Promise<void> {
  if (body === null) return
  try {
    await body.cancel()
  } catch {
    // The body may already be locked or errored; cancellation is best effort.
  }
}

async function readLimitedBody(body: ReadableStream<Uint8Array> | null, limit: number): Promise<string> {
  if (body === null) return ''
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > limit) {
        await reader.cancel()
        throw new ResponseTooLargeError(limit)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks, total).toString('utf8')
}

function validHttpUrl(value: string): string | undefined {
  try {
    const url = new URL(value)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
    return url.toString()
  } catch {
    return undefined
  }
}

async function fetchFeed(
  feed: NewsFeedConfig,
  settings: ResolvedSettings,
  signal: AbortSignal,
): Promise<FetchOutcome> {
  const startedAt = Date.now()
  const initialUrl = validHttpUrl(feed.url)
  if (initialUrl === undefined) {
    return {
      ok: false,
      diagnostic: {
        ...diagnostic(settings.id, 'error', 'invalid_feed_url', 'Feed URL must be a valid HTTP(S) URL', { feedUrl: feed.url }),
        durationMs: Date.now() - startedAt,
      },
    }
  }

  const controller = new AbortController()
  let timedOut = false
  const onAbort = (): void => controller.abort(signal.reason)
  signal.addEventListener('abort', onAbort, { once: true })
  if (signal.aborted) onAbort()
  const timeout = setTimeout(() => {
    timedOut = true
    controller.abort(new Error(`Feed request timed out after ${settings.timeoutMs}ms`))
  }, settings.timeoutMs)

  let currentUrl = initialUrl
  try {
    for (let redirects = 0; ; redirects += 1) {
      const response = await fetch(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*',
          'user-agent': settings.userAgent,
        },
      })

      if ([301, 302, 303, 307, 308].includes(response.status)) {
        await cancelBody(response.body)
        const location = response.headers.get('location')
        if (location === null) {
          return {
            ok: false,
            diagnostic: {
              ...diagnostic(settings.id, 'error', 'redirect_without_location', `Feed returned HTTP ${response.status} without Location`, { feedUrl: feed.url, responseUrl: currentUrl }),
              durationMs: Date.now() - startedAt,
            },
          }
        }
        if (redirects >= settings.maxRedirects) {
          return {
            ok: false,
            diagnostic: {
              ...diagnostic(settings.id, 'error', 'too_many_redirects', `Feed exceeded ${settings.maxRedirects} redirects`, { feedUrl: feed.url, responseUrl: currentUrl }),
              durationMs: Date.now() - startedAt,
            },
          }
        }
        const nextUrl = validHttpUrl(new URL(location, currentUrl).toString())
        if (nextUrl === undefined) {
          return {
            ok: false,
            diagnostic: {
              ...diagnostic(settings.id, 'error', 'invalid_redirect', 'Feed redirected to a non-HTTP(S) URL', { feedUrl: feed.url, responseUrl: currentUrl, location }),
              durationMs: Date.now() - startedAt,
            },
          }
        }
        currentUrl = nextUrl
        continue
      }

      if (!response.ok) {
        await cancelBody(response.body)
        return {
          ok: false,
          diagnostic: {
            ...diagnostic(settings.id, 'error', 'http_error', `Feed returned HTTP ${response.status} ${response.statusText}`.trim(), { feedUrl: feed.url, responseUrl: currentUrl, status: response.status }),
            durationMs: Date.now() - startedAt,
          },
        }
      }

      const contentLength = response.headers.get('content-length')
      if (contentLength !== null && Number(contentLength) > settings.maxResponseBytes) {
        await cancelBody(response.body)
        return {
          ok: false,
          diagnostic: {
            ...diagnostic(settings.id, 'error', 'response_too_large', `Feed response exceeds ${settings.maxResponseBytes} bytes`, { feedUrl: feed.url, responseUrl: currentUrl, limit: settings.maxResponseBytes }),
            durationMs: Date.now() - startedAt,
          },
        }
      }

      let xml: string
      try {
        xml = await readLimitedBody(response.body, settings.maxResponseBytes)
      } catch (error) {
        if (error instanceof ResponseTooLargeError) {
          return {
            ok: false,
            diagnostic: {
              ...diagnostic(settings.id, 'error', 'response_too_large', error.message, { feedUrl: feed.url, responseUrl: currentUrl, limit: settings.maxResponseBytes }),
              durationMs: Date.now() - startedAt,
            },
          }
        }
        throw error
      }
      return { ok: true, xml, responseUrl: currentUrl }
    }
  } catch (error) {
    const code = signal.aborted ? 'aborted' : timedOut ? 'timeout' : 'fetch_error'
    const level = code === 'aborted' ? 'warn' : 'error'
    const message = signal.aborted
      ? 'Feed request aborted'
      : timedOut
        ? `Feed request timed out after ${settings.timeoutMs}ms`
        : `Feed request failed: ${errorMessage(error)}`
    return {
      ok: false,
      diagnostic: {
        ...diagnostic(settings.id, level, code, message, { feedUrl: feed.url, responseUrl: currentUrl }),
        durationMs: Date.now() - startedAt,
      },
    }
  } finally {
    clearTimeout(timeout)
    signal.removeEventListener('abort', onAbort)
  }
}

function queryTerms(text: string): string[] {
  return [...new Set(text.trim().toLocaleLowerCase().split(/\s+/).filter((term) => term !== ''))]
}

function scoreItem(item: NormalizedFeedItem, terms: readonly string[], queryText: string): number {
  if (terms.length === 0) return 1
  const title = item.title.toLocaleLowerCase()
  const body = `${item.snippet}\n${item.content ?? ''}\n${item.author ?? ''}`.toLocaleLowerCase()
  let score = 0
  for (const term of terms) {
    if (title.includes(term)) score += 3
    else if (body.includes(term)) score += 1
  }
  const normalizedQuery = queryText.trim().toLocaleLowerCase()
  if (normalizedQuery !== '' && title.includes(normalizedQuery)) score += 2
  return score
}

function parseDateBoundary(value: string, endOfDay: boolean): number | undefined {
  const trimmed = value.trim()
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed) && endOfDay) {
    const parsed = Date.parse(`${trimmed}T23:59:59.999Z`)
    return Number.isFinite(parsed) ? parsed : undefined
  }
  const parsed = Date.parse(trimmed)
  return Number.isFinite(parsed) ? parsed : undefined
}

function dateWindow(query: SearchQuery, context: SearchContext, provider: string): {
  sinceMs?: number
  untilMs?: number
  active: boolean
  diagnostics: ProviderDiagnostic[]
} {
  const filters = query.filters
  const diagnostics: ProviderDiagnostic[] = []
  let sinceMs: number | undefined
  let untilMs: number | undefined
  if (typeof filters?.since === 'string') {
    sinceMs = parseDateBoundary(filters.since, false)
    if (sinceMs === undefined) diagnostics.push(diagnostic(provider, 'warn', 'invalid_since', `Ignored invalid since date: ${filters.since}`))
  }
  if (typeof filters?.until === 'string') {
    untilMs = parseDateBoundary(filters.until, true)
    if (untilMs === undefined) diagnostics.push(diagnostic(provider, 'warn', 'invalid_until', `Ignored invalid until date: ${filters.until}`))
  }
  if (typeof filters?.maxAgeDays === 'number') {
    if (!Number.isFinite(filters.maxAgeDays) || filters.maxAgeDays < 0) {
      diagnostics.push(diagnostic(provider, 'warn', 'invalid_max_age', `Ignored invalid maxAgeDays: ${filters.maxAgeDays}`))
    } else {
      const cutoff = context.now.getTime() - filters.maxAgeDays * 86_400_000
      sinceMs = sinceMs === undefined ? cutoff : Math.max(sinceMs, cutoff)
    }
  }
  return {
    ...(sinceMs === undefined ? {} : { sinceMs }),
    ...(untilMs === undefined ? {} : { untilMs }),
    active: sinceMs !== undefined || untilMs !== undefined,
    diagnostics,
  }
}

function sourceFeedMetadata(feed: NewsFeedConfig, feedTitle: string | undefined, responseUrl: string): Record<string, unknown> {
  const title = feed.title ?? feedTitle
  return {
    sourceFeed: feed.url,
    ...(title === undefined ? {} : { sourceFeedTitle: title }),
    feedResponseUrl: responseUrl,
    sourceFeeds: [{ url: feed.url, ...(title === undefined ? {} : { title }) }],
  }
}

function toEvidence(
  item: NormalizedFeedItem,
  feed: NewsFeedConfig,
  feedTitle: string | undefined,
  responseUrl: string,
  format: 'rss2' | 'atom',
  settings: ResolvedSettings,
  query: SearchQuery,
  terms: readonly string[],
): SearchEvidence {
  const url = item.url === undefined ? undefined : canonicalUrl(item.url) ?? item.url
  const locator = url ?? `${feed.url}#${item.guid ?? item.title}`
  const includeContent = query.filters?.includeContent !== false && item.content !== undefined && item.content !== ''
  const content = includeContent ? item.content : undefined
  const citationQuote = content === undefined ? undefined : content.slice(0, Math.min(content.length, 800))
  return {
    id: stableId(settings.id, locator),
    provider: settings.id,
    kind: 'news',
    title: item.title,
    ...(url === undefined ? {} : { url }),
    snippet: item.snippet === '' ? item.title : item.snippet,
    ...(content === undefined ? {} : { content }),
    ...(item.publishedAt === undefined ? {} : { publishedAt: item.publishedAt }),
    ...(item.author === undefined ? {} : { author: item.author }),
    score: scoreItem(item, terms, query.text),
    citations: citationQuote === undefined
      ? []
      : [{ quote: citationQuote, start: 0, end: citationQuote.length, locator: `item:${item.title}` }],
    metadata: {
      ...sourceFeedMetadata(feed, feedTitle, responseUrl),
      format,
      ...(item.guid === undefined ? {} : { guid: item.guid }),
      ...(item.categories.length === 0 ? {} : { categories: item.categories }),
    },
  }
}

function evidenceSourceFeeds(metadata: Readonly<Record<string, unknown>>): Array<{ url: string; title?: string }> {
  const value = metadata.sourceFeeds
  if (!Array.isArray(value)) return []
  const feeds: Array<{ url: string; title?: string }> = []
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.url !== 'string') continue
    feeds.push({ url: entry.url, ...(typeof entry.title === 'string' ? { title: entry.title } : {}) })
  }
  return feeds
}

function citationMatchesContent(citation: EvidenceCitation, content: string): boolean {
  if (citation.quote === '') return false
  if (citation.start === undefined || citation.end === undefined) {
    return citation.start === undefined && citation.end === undefined && content.includes(citation.quote)
  }
  return Number.isInteger(citation.start)
    && Number.isInteger(citation.end)
    && citation.start >= 0
    && citation.end >= citation.start
    && citation.end <= content.length
    && content.slice(citation.start, citation.end) === citation.quote
}

function citationsForContent(source: SearchEvidence, content: string | undefined): EvidenceCitation[] {
  if (content === undefined) return []
  return source.citations
    .filter((citation) => citationMatchesContent(citation, content))
    .filter((citation, index, all) =>
      all.findIndex((candidate) => candidate.quote === citation.quote && candidate.locator === citation.locator) === index,
    )
    .slice(0, 8)
}

function dedupeByCanonicalUrl(items: readonly SearchEvidence[]): SearchEvidence[] {
  const byKey = new Map<string, SearchEvidence>()
  for (const item of items) {
    const key = item.url === undefined ? `id:${item.id}` : `url:${canonicalUrl(item.url) ?? item.url}`
    const existing = byKey.get(key)
    if (existing === undefined) {
      byKey.set(key, item)
      continue
    }
    const preferred = item.score >= existing.score ? item : existing
    const contentSource = item.content !== undefined && item.content.length >= (existing.content?.length ?? 0)
      ? item
      : existing
    const candidateContent = contentSource.content
    const citations = citationsForContent(contentSource, candidateContent)
    const content = citations.length === 0 ? undefined : candidateContent
    const snippet = item.snippet.length >= existing.snippet.length ? item.snippet : existing.snippet
    const sourceFeeds = [...evidenceSourceFeeds(existing.metadata), ...evidenceSourceFeeds(item.metadata)]
    const uniqueSources = new Map(sourceFeeds.map((feed) => [`${feed.url}\u0000${feed.title ?? ''}`, feed]))
    const { content: _preferredContent, ...preferredWithoutContent } = preferred
    byKey.set(key, {
      ...preferredWithoutContent,
      score: Math.max(existing.score, item.score),
      snippet,
      ...(content === undefined ? {} : { content }),
      citations,
      metadata: {
        ...preferred.metadata,
        sourceFeeds: [...uniqueSources.values()],
      },
    })
  }
  return [...byKey.values()]
}

function compareEvidence(left: SearchEvidence, right: SearchEvidence): number {
  if (right.score !== left.score) return right.score - left.score
  const leftTime = left.publishedAt === undefined ? 0 : Date.parse(left.publishedAt)
  const rightTime = right.publishedAt === undefined ? 0 : Date.parse(right.publishedAt)
  if (leftTime !== rightTime) return rightTime - leftTime
  return left.title.localeCompare(right.title)
}

export function createNewsProvider(options: NewsProviderOptions = {}): SearchProvider {
  return {
    id: options.id ?? DEFAULT_NEWS_PROVIDER_ID,
    kinds: ['news'],
    async search(query: SearchQuery, context: SearchContext): Promise<ProviderResult> {
      const startedAt = Date.now()
      const { settings, diagnostics } = resolveSettings(options, context)
      if (context.signal.aborted) {
        diagnostics.push({ ...diagnostic(settings.id, 'warn', 'aborted', 'News search aborted before fetching feeds'), durationMs: Date.now() - startedAt })
        return { items: [], diagnostics }
      }
      if (settings.feeds.length === 0) {
        diagnostics.push({ ...diagnostic(settings.id, 'warn', 'no_feeds', 'No news feeds configured'), durationMs: Date.now() - startedAt })
        return { items: [], diagnostics }
      }

      const terms = queryTerms(query.text)
      const window = dateWindow(query, context, settings.id)
      diagnostics.push(...window.diagnostics)
      const candidates: SearchEvidence[] = []
      let parsedItemCount = 0

      for (const feed of settings.feeds) {
        if (context.signal.aborted) {
          diagnostics.push({ ...diagnostic(settings.id, 'warn', 'aborted', 'News search aborted while fetching feeds', { feedUrl: feed.url }), durationMs: Date.now() - startedAt })
          break
        }
        const outcome = await fetchFeed(feed, settings, context.signal)
        if (!outcome.ok) {
          diagnostics.push(outcome.diagnostic)
          continue
        }

        let feedTitle: string | undefined
        try {
          const parsed = parseFeed(outcome.xml, feed.url)
          feedTitle = parsed.title
          parsedItemCount += parsed.items.length
          for (const warning of parsed.warnings) {
            diagnostics.push(diagnostic(settings.id, 'warn', 'invalid_feed_item', warning, { feedUrl: feed.url }))
          }
          if (parsed.items.length === 0) {
            diagnostics.push(diagnostic(settings.id, 'info', 'empty_feed', 'Feed contained no usable items', { feedUrl: feed.url, format: parsed.format }))
          }
          for (const item of parsed.items) {
            if (window.active) {
              if (item.publishedAt === undefined) continue
              const publishedMs = Date.parse(item.publishedAt)
              if (!Number.isFinite(publishedMs)) continue
              if (window.sinceMs !== undefined && publishedMs < window.sinceMs) continue
              if (window.untilMs !== undefined && publishedMs > window.untilMs) continue
            }
            candidates.push(toEvidence(item, feed, feedTitle, outcome.responseUrl, parsed.format, settings, query, terms))
          }
        } catch (error) {
          if (error instanceof FeedParseError) {
            diagnostics.push({
              ...diagnostic(settings.id, 'error', error.code, error.message, { feedUrl: feed.url, responseUrl: outcome.responseUrl }),
              durationMs: Date.now() - startedAt,
            })
          } else {
            diagnostics.push({
              ...diagnostic(settings.id, 'error', 'invalid_feed', `Unable to parse feed: ${errorMessage(error)}`, { feedUrl: feed.url, responseUrl: outcome.responseUrl }),
              durationMs: Date.now() - startedAt,
            })
          }
        }
      }

      const matching = candidates.filter((item) => {
        if (terms.length === 0) return true
        const haystack = `${item.title}\n${item.snippet}\n${item.content ?? ''}\n${item.author ?? ''}`.toLocaleLowerCase()
        return terms.every((term) => haystack.includes(term))
      })
      const deduped = dedupeByCanonicalUrl(matching).sort(compareEvidence)
      const requestedLimit = query.limit
      const limit = typeof requestedLimit === 'number' && Number.isFinite(requestedLimit)
        ? Math.max(0, Math.floor(requestedLimit))
        : 20
      const items = deduped.slice(0, limit)
      if (deduped.length > items.length) {
        diagnostics.push(diagnostic(settings.id, 'info', 'results_truncated', `Returned ${items.length} of ${deduped.length} matching items`, {
          candidates: parsedItemCount,
          matched: deduped.length,
          returned: items.length,
        }))
      } else if (items.length === 0) {
        diagnostics.push(diagnostic(settings.id, 'info', 'no_matches', 'No feed items matched the query and filters', {
          candidates: parsedItemCount,
        }))
      }
      return { items, diagnostics }
    },
  }
}
