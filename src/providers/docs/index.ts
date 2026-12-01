import type {
  ProviderDiagnostic,
  ProviderResult,
  SearchContext,
  SearchEvidence,
  SearchProvider,
  SearchQuery,
} from '../../types.js'
import { canonicalUrl, stableId } from '../../util.js'
import { extractReadableDocument } from './html.js'
import { DocsHttpError, fetchText } from './http.js'
import { parseSitemap } from './sitemap.js'
import { resolveDocsOptions } from './options.js'
import type { DocsProviderOptions, ResolvedDocsOptions } from './options.js'

export const DOCS_PROVIDER_ID = 'docs'
export const DEFAULT_DOCS_PROVIDER_ID = DOCS_PROVIDER_ID
export type { DocsProviderOptions } from './options.js'

interface RootScope {
  readonly kind: 'root'
  readonly origin: string
  readonly pathname: string
}

interface SitemapScope {
  readonly kind: 'sitemap'
  readonly origin: string
}

type Scope = RootScope | SitemapScope

interface Candidate {
  readonly url: string
  readonly sitemap: string
  readonly title: string
  readonly lastmod?: string
  readonly matchedTerms: readonly string[]
  readonly score: number
  content?: string
  contentTitle?: string
  contentExtracted: boolean
}

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'how', 'in', 'is', 'it',
  'of', 'on', 'or', 'that', 'the', 'this', 'to', 'was', 'what', 'when', 'where', 'which',
  'who', 'why', 'with',
])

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
    provider: DOCS_PROVIDER_ID,
    ...(metadata === undefined ? {} : { metadata }),
  }
}

function parseHttpUrl(value: string, base?: string): URL | undefined {
  try {
    const url = new URL(value, base)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
    if (url.username !== '' || url.password !== '') return undefined
    url.hash = ''
    return url
  } catch {
    return undefined
  }
}

function canonicalHttpUrl(value: string, base?: string): string | undefined {
  const url = parseHttpUrl(value, base)
  return url === undefined ? undefined : canonicalUrl(url.toString())
}

function sameOrigin(left: URL, right: URL): boolean {
  return left.origin === right.origin
}

function isWithinRoot(url: URL, scope: RootScope): boolean {
  if (url.origin !== scope.origin) return false
  const rootWithoutSlash = scope.pathname.endsWith('/') ? scope.pathname.slice(0, -1) : scope.pathname
  return url.pathname === rootWithoutSlash || url.pathname.startsWith(scope.pathname)
}

function isAllowedPageUrl(url: URL, scopes: readonly Scope[]): boolean {
  return scopes.some(scope => scope.kind === 'root' ? isWithinRoot(url, scope) : url.origin === scope.origin)
}

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

function titleFromUrl(url: URL): string {
  const segments = url.pathname.split('/').filter(segment => segment.length > 0)
  const last = segments.at(-1) ?? url.hostname
  const cleaned = safeDecode(last)
    .replace(/\.(?:html?|php|aspx?)$/i, '')
    .replace(/[-_]+/g, ' ')
    .trim()
  if (cleaned.length === 0) return url.hostname
  return cleaned.replace(/(^|\s)(\p{L})/gu, (_match, prefix: string, letter: string) => `${prefix}${letter.toLocaleUpperCase()}`)
}

function queryTerms(text: string): string[] {
  const all = text.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
  const filtered = all.filter(term => !STOP_WORDS.has(term))
  return [...new Set(filtered.length > 0 ? filtered : all)]
}

function domainName(value: string): string {
  const trimmed = value.trim().toLowerCase().replace(/^\.+/, '')
  const url = parseHttpUrl(trimmed.includes('://') ? trimmed : `https://${trimmed}`)
  return url?.hostname ?? trimmed
}

function domainMatches(hostname: string, pattern: string): boolean {
  return hostname === pattern || hostname.endsWith(`.${pattern}`)
}

function passesDomainFilters(url: URL, query: SearchQuery): boolean {
  const filters = query.filters
  if (filters === undefined) return true
  const allowed = filters.domains?.map(domainName).filter(Boolean)
  const excluded = filters.excludeDomains?.map(domainName).filter(Boolean)
  if (allowed !== undefined && allowed.length > 0 && !allowed.some(pattern => domainMatches(url.hostname, pattern))) return false
  if (excluded !== undefined && excluded.some(pattern => domainMatches(url.hostname, pattern))) return false
  return true
}

function candidateSearchText(candidate: Candidate): string {
  const url = new URL(candidate.url)
  return `${safeDecode(url.pathname)} ${candidate.title}`.toLocaleLowerCase()
}

function scoreCandidate(candidate: Candidate, terms: readonly string[], queryText: string): number {
  const url = new URL(candidate.url)
  const title = candidate.title.toLocaleLowerCase()
  const path = safeDecode(url.pathname).toLocaleLowerCase()
  const haystack = candidateSearchText(candidate)
  let score = 0
  for (const term of terms) {
    if (title.includes(term)) score += 5
    if (path.includes(term)) score += 3
    if (haystack.includes(term)) score += 1
  }
  if (title === queryText.toLocaleLowerCase()) score += 4
  if (terms.every(term => title.includes(term))) score += 2
  score += terms.length / Math.max(1, terms.length)
  score -= Math.min(1, url.pathname.length / 1_000)
  return Math.round(score * 1_000) / 1_000
}

function compareCandidates(left: Candidate, right: Candidate): number {
  if (right.score !== left.score) return right.score - left.score
  return left.url.localeCompare(right.url)
}

function selectSnippet(content: string, terms: readonly string[], maxChars: number): { quote: string; start: number; end: number } {
  const lower = content.toLocaleLowerCase()
  let firstMatch = -1
  for (const term of terms) {
    const index = lower.indexOf(term)
    if (index !== -1 && (firstMatch === -1 || index < firstMatch)) firstMatch = index
  }
  if (firstMatch === -1) firstMatch = 0

  let start = Math.max(0, firstMatch - 80)
  if (start > 0) {
    const nextSpace = content.indexOf(' ', start)
    if (nextSpace !== -1 && nextSpace < firstMatch) start = nextSpace + 1
  }
  let end = Math.min(content.length, start + maxChars)
  if (end < content.length) {
    const previousSpace = content.lastIndexOf(' ', end)
    if (previousSpace > start + Math.floor(maxChars / 2)) end = previousSpace
  }
  return { quote: content.slice(start, end), start, end }
}

function buildEvidence(candidate: Candidate, terms: readonly string[], maxSnippetChars: number): SearchEvidence {
  const title = candidate.contentTitle ?? candidate.title
  const content = candidate.content
  if (content !== undefined && content.length > 0) {
    const selection = selectSnippet(content, terms, maxSnippetChars)
    return {
      id: stableId(DOCS_PROVIDER_ID, candidate.url),
      provider: DOCS_PROVIDER_ID,
      kind: 'docs',
      title,
      url: candidate.url,
      snippet: selection.quote,
      content,
      score: candidate.score,
      citations: [{
        quote: selection.quote,
        start: selection.start,
        end: selection.end,
        locator: title,
      }],
      metadata: {
        sitemap: candidate.sitemap,
        matchedTerms: candidate.matchedTerms,
        titleSource: candidate.contentTitle === undefined ? 'url' : 'html',
        contentExtracted: true,
        extractor: 'stdlib-html-v1',
        ...(candidate.lastmod === undefined ? {} : { lastmod: candidate.lastmod }),
      },
    }
  }

  const url = new URL(candidate.url)
  return {
    id: stableId(DOCS_PROVIDER_ID, candidate.url),
    provider: DOCS_PROVIDER_ID,
    kind: 'docs',
    title,
    url: candidate.url,
    snippet: `Sitemap entry for ${title} (${url.pathname}).`,
    score: candidate.score,
    citations: [],
    metadata: {
      sitemap: candidate.sitemap,
      matchedTerms: candidate.matchedTerms,
      titleSource: 'url',
      contentExtracted: false,
      ...(candidate.lastmod === undefined ? {} : { lastmod: candidate.lastmod }),
    },
  }
}

async function discoverCandidates(
  initialSitemaps: readonly string[],
  scopes: readonly Scope[],
  options: ResolvedDocsOptions,
  signal: AbortSignal,
  diagnostics: ProviderDiagnostic[],
): Promise<Candidate[]> {
  const queue = [...initialSitemaps]
  const seenSitemaps = new Set<string>()
  const pages = new Map<string, Candidate>()
  let fetchedSitemaps = 0
  let outOfScope = 0
  let truncated = false

  sitemapLoop: while (queue.length > 0 && fetchedSitemaps < options.maxSitemaps) {
    const sitemapUrl = queue.shift()
    if (sitemapUrl === undefined || seenSitemaps.has(sitemapUrl)) continue
    seenSitemaps.add(sitemapUrl)
    fetchedSitemaps += 1
    const started = Date.now()
    try {
      const xml = await fetchText(sitemapUrl, {
        signal,
        timeoutMs: options.timeoutMs,
        maxBytes: options.maxResponseBytes,
        userAgent: options.userAgent,
        validateRedirect: next => sameOrigin(next, new URL(sitemapUrl)),
      })
      const parsed = parseSitemap(xml, options.maxUrls)
      if (parsed === undefined) {
        diagnostics.push(diagnostic('warn', 'docs_invalid_sitemap', 'Sitemap response is not a supported XML sitemap', { url: sitemapUrl }))
        continue
      }
      if (parsed.kind === 'index') {
        for (const entry of parsed.entries) {
          const child = canonicalHttpUrl(entry.url, sitemapUrl)
          if (child === undefined) continue
          if (!sameOrigin(new URL(child), new URL(sitemapUrl))) {
            outOfScope += 1
            continue
          }
          if (!seenSitemaps.has(child)) queue.push(child)
        }
      } else {
        for (const entry of parsed.entries) {
          const page = canonicalHttpUrl(entry.url, sitemapUrl)
          if (page === undefined) continue
          const pageUrl = new URL(page)
          if (!isAllowedPageUrl(pageUrl, scopes)) {
            outOfScope += 1
            continue
          }
          if (!pages.has(page)) {
            pages.set(page, {
              url: page,
              sitemap: sitemapUrl,
              title: titleFromUrl(pageUrl),
              matchedTerms: [],
              score: 0,
              contentExtracted: false,
              ...(entry.lastmod === undefined ? {} : { lastmod: entry.lastmod }),
            })
          }
          if (pages.size >= options.maxUrls) {
            truncated = true
            break sitemapLoop
          }
        }
      }
    } catch (error) {
      const code = error instanceof DocsHttpError ? error.code : 'network_error'
      const message = error instanceof Error ? error.message : String(error)
      diagnostics.push(diagnostic(code === 'aborted' ? 'error' : 'warn', `docs_sitemap_${code}`, message, {
        url: sitemapUrl,
        durationMs: Date.now() - started,
        ...(error instanceof DocsHttpError && error.status !== undefined ? { status: error.status } : {}),
      }))
      if (code === 'aborted') break
    }
  }

  if (queue.length > 0 && fetchedSitemaps >= options.maxSitemaps) {
    diagnostics.push(diagnostic('warn', 'docs_sitemap_limit', `Stopped after ${fetchedSitemaps} sitemaps`, { remaining: queue.length }))
  }
  if (truncated) {
    diagnostics.push(diagnostic('warn', 'docs_url_limit', `Stopped after ${options.maxUrls} candidate URLs`))
  }
  if (outOfScope > 0) {
    diagnostics.push(diagnostic('info', 'docs_scope_filtered', `Skipped ${outOfScope} sitemap entries outside configured scope`, { skipped: outOfScope }))
  }
  return [...pages.values()]
}


async function mapLimited<T, R>(items: readonly T[], concurrency: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = []
  const width = Math.max(1, concurrency)
  for (let index = 0; index < items.length; index += width) {
    const chunk = items.slice(index, index + width)
    results.push(...await Promise.all(chunk.map(task)))
  }
  return results
}

async function enrichCandidate(
  candidate: Candidate,
  terms: readonly string[],
  scopes: readonly Scope[],
  options: ResolvedDocsOptions,
  signal: AbortSignal,
  diagnostics: ProviderDiagnostic[],
): Promise<Candidate> {
  const started = Date.now()
  try {
    const html = await fetchText(candidate.url, {
      signal,
      timeoutMs: options.timeoutMs,
      maxBytes: options.maxResponseBytes,
      userAgent: options.userAgent,
      validateRedirect: next => isAllowedPageUrl(next, scopes),
    })
    const extracted = extractReadableDocument(html, options.maxContentChars)
    if (extracted.text.length === 0) {
      diagnostics.push(diagnostic('warn', 'docs_empty_content', 'Page contained no extractable readable text', { url: candidate.url }))
      return candidate
    }
    const lower = extracted.text.toLocaleLowerCase()
    const contentMatches = terms.filter(term => lower.includes(term)).length
    return {
      ...candidate,
      content: extracted.text,
      ...(extracted.title === undefined ? {} : { contentTitle: extracted.title }),
      contentExtracted: true,
      score: Math.round((candidate.score + Math.min(5, contentMatches) * 0.1) * 1_000) / 1_000,
    }
  } catch (error) {
    const code = error instanceof DocsHttpError ? error.code : 'network_error'
    diagnostics.push(diagnostic(code === 'aborted' ? 'error' : 'warn', `docs_page_${code}`, error instanceof Error ? error.message : String(error), {
      url: candidate.url,
      durationMs: Date.now() - started,
      ...(error instanceof DocsHttpError && error.status !== undefined ? { status: error.status } : {}),
    }))
    return candidate
  }
}

export function createDocsProvider(options: DocsProviderOptions = {}): SearchProvider {
  return {
    id: DOCS_PROVIDER_ID,
    kinds: ['docs'],
    async search(query: SearchQuery, context: SearchContext): Promise<ProviderResult> {
      const started = Date.now()
      const resolved = resolveDocsOptions(options, context.config)
      const diagnostics: ProviderDiagnostic[] = resolved.warnings.map(message => diagnostic('warn', 'docs_invalid_config', message))

      if (context.signal.aborted) {
        diagnostics.push(diagnostic('error', 'docs_aborted', 'Documentation search was aborted'))
        return { items: [], diagnostics }
      }

      const scopes: Scope[] = []
      const initialSitemaps: string[] = []
      for (const value of resolved.roots) {
        const url = parseHttpUrl(value)
        if (url === undefined) {
          diagnostics.push(diagnostic('warn', 'docs_invalid_root', 'Documentation root must be an HTTP(S) URL without credentials', { value }))
          continue
        }
        if (!url.pathname.endsWith('/')) url.pathname += '/'
        scopes.push({ kind: 'root', origin: url.origin, pathname: url.pathname })
        initialSitemaps.push(new URL('sitemap.xml', url).toString())
      }
      for (const value of resolved.sitemaps) {
        const url = parseHttpUrl(value)
        if (url === undefined) {
          diagnostics.push(diagnostic('warn', 'docs_invalid_sitemap_url', 'Sitemap URL must be an HTTP(S) URL without credentials', { value }))
          continue
        }
        scopes.push({ kind: 'sitemap', origin: url.origin })
        initialSitemaps.push(url.toString())
      }

      if (scopes.length === 0) {
        diagnostics.push(diagnostic('warn', 'docs_not_configured', 'No valid documentation roots or sitemap URLs were configured'))
        return { items: [], diagnostics }
      }

      const terms = queryTerms(query.text)
      if (terms.length === 0) {
        diagnostics.push(diagnostic('info', 'docs_empty_query', 'Documentation query contained no searchable terms'))
        return { items: [], diagnostics }
      }

      const uniqueSitemaps = [...new Set(initialSitemaps.map(value => canonicalUrl(value)).filter((value): value is string => value !== undefined))]
      const discovered = await discoverCandidates(uniqueSitemaps, scopes, resolved, context.signal, diagnostics)
      const matched = discovered
        .filter(candidate => passesDomainFilters(new URL(candidate.url), query))
        .map((candidate): Candidate | undefined => {
          const haystack = candidateSearchText(candidate)
          const matchedTerms = terms.filter(term => haystack.includes(term))
          return matchedTerms.length === terms.length
            ? { ...candidate, matchedTerms, score: scoreCandidate(candidate, terms, query.text) }
            : undefined
        })
        .filter((candidate): candidate is Candidate => candidate !== undefined)
        .sort(compareCandidates)

      if (matched.length === 0) {
        diagnostics.push(diagnostic('info', 'docs_no_matches', 'No sitemap URLs matched all query terms', { terms }))
        return { items: [], diagnostics }
      }

      const requestedLimit = query.limit
      const limit = typeof requestedLimit === 'number' && Number.isFinite(requestedLimit)
        ? Math.max(1, Math.min(50, Math.floor(requestedLimit)))
        : 10
      const selected = matched.slice(0, limit)
      const includeContent = query.filters?.includeContent ?? resolved.includeContent
      let enriched = selected
      if (includeContent) {
        if (resolved.maxPageFetches === 0) {
          diagnostics.push(diagnostic('warn', 'docs_content_disabled', 'includeContent was requested but maxPageFetches is 0'))
        } else {
          const fetchCount = Math.min(resolved.maxPageFetches, selected.length)
          if (selected.length > fetchCount) {
            diagnostics.push(diagnostic('info', 'docs_content_limit', `Extracted content for ${fetchCount} of ${selected.length} selected pages`, {
              fetched: fetchCount,
              selected: selected.length,
            }))
          }
          const head = await mapLimited(selected.slice(0, fetchCount), 4, candidate =>
            enrichCandidate(candidate, terms, scopes, resolved, context.signal, diagnostics),
          )
          enriched = [...head, ...selected.slice(fetchCount)]
        }
      }

      const items = enriched
        .slice(0, limit)
        .sort(compareCandidates)
        .map(candidate => buildEvidence(candidate, terms, resolved.maxSnippetChars))
      if (items.length === 0) {
        diagnostics.push(diagnostic('info', 'docs_no_matches', 'No documentation evidence was returned', { durationMs: Date.now() - started }))
      }
      return { items, diagnostics }
    },
  }
}

export default DOCS_PROVIDER_ID
