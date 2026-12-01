import type {
  ProviderDiagnostic,
  ProviderResult,
  SearchContext,
  SearchEvidence,
  SearchProvider,
  SearchQuery,
} from '../../types.js'
import { canonicalUrl, stableId } from '../../util.js'
import {
  createAllowlist,
  domainsFromUrls,
  isUrlInScope,
  isSitemapUrlInScope,
  normalizeDomainRule,
  normalizeUrlRule,
  parseHttpUrl,
  sitemapOrigins,
} from './allowlist.js'
import type { SiteAllowlist } from './allowlist.js'
import { extractReadableDocument } from './html.js'
import { fetchText, SiteHttpError } from './http.js'
import { isLoopbackHostname } from './network.js'
import { resolveSiteOptions } from './options.js'
import type { ResolvedSiteOptions, SiteProviderOptions } from './options.js'
import { parseSitemap } from './sitemap.js'

export const SITE_PROVIDER_ID = 'site'
export const DEFAULT_SITE_PROVIDER_ID = SITE_PROVIDER_ID
export type { SiteProviderOptions } from './options.js'

interface Candidate {
  readonly url: string
  readonly source: 'configured' | 'sitemap'
  readonly sitemap?: string
  readonly lastmod?: string
  readonly order: number
}

interface RankedCandidate extends Candidate {
  readonly urlScore: number
}

interface SitemapTask {
  readonly url: string
  readonly depth: number
  readonly kind: 'sitemap' | 'robots'
  readonly automatic: boolean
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
    provider: SITE_PROVIDER_ID,
    ...(metadata === undefined ? {} : { metadata }),
  }
}

function canonicalHttpUrl(value: string, base?: string): string | undefined {
  const url = parseHttpUrl(value, base)
  return url === undefined ? undefined : canonicalUrl(url.toString())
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
  const words = text.toLocaleLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
  const filtered = words.filter(term => !STOP_WORDS.has(term))
  const primary = filtered.length > 0 ? filtered : words
  const expanded: string[] = []
  for (const term of primary) {
    expanded.push(term)
    if (/^[\p{Script=Han}]+$/u.test(term) && term.length > 2) {
      for (let index = 0; index < term.length - 1; index += 1) expanded.push(term.slice(index, index + 2))
    }
  }
  return [...new Set(expanded)].slice(0, 32)
}

function scoreUrl(url: URL, terms: readonly string[], queryText: string): number {
  const path = safeDecode(url.pathname).toLocaleLowerCase()
  const host = url.hostname.toLocaleLowerCase()
  const title = titleFromUrl(url).toLocaleLowerCase()
  let score = 0
  for (const term of terms) {
    if (title.includes(term)) score += 4
    if (path.includes(term)) score += 3
    if (host.includes(term)) score += 1
  }
  const phrase = queryText.toLocaleLowerCase().trim()
  if (phrase.length > 0 && path.includes(phrase)) score += 3
  score += 1 / Math.max(1, terms.length)
  score -= Math.min(1, url.pathname.length / 2_000)
  return Math.round(score * 1_000) / 1_000
}

function selectSnippet(
  content: string,
  terms: readonly string[],
  maxChars: number,
): { quote: string; start: number; end: number } {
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
  if (end <= start && content.length > 0) end = Math.min(content.length, start + 1)
  return { quote: content.slice(start, end), start, end }
}

function buildEvidence(input: {
  candidate: RankedCandidate
  finalUrl: string
  title: string
  content: string
  matchedTerms: readonly string[]
  score: number
  redirected: boolean
  redirectChain: readonly string[]
  includeContent: boolean
  maxSnippetChars: number
}): SearchEvidence {
  const selection = selectSnippet(input.content, input.matchedTerms, input.maxSnippetChars)
  return {
    id: stableId(SITE_PROVIDER_ID, input.finalUrl),
    provider: SITE_PROVIDER_ID,
    kind: 'site',
    title: input.title,
    url: input.finalUrl,
    snippet: selection.quote,
    ...(input.includeContent ? { content: input.content } : {}),
    score: Math.round(input.score * 1_000) / 1_000,
    citations: [{
      quote: selection.quote,
      start: selection.start,
      end: selection.end,
      locator: input.title,
    }],
    metadata: {
      source: input.candidate.source,
      ...(input.candidate.sitemap === undefined ? {} : { sitemap: input.candidate.sitemap }),
      ...(input.candidate.lastmod === undefined ? {} : { lastmod: input.candidate.lastmod }),
      matchedTerms: input.matchedTerms,
      redirected: input.redirected,
      ...(input.redirected ? { redirectChain: input.redirectChain } : {}),
      extractor: 'stdlib-html-v1',
    },
  }
}

function compareCandidates(left: RankedCandidate, right: RankedCandidate): number {
  if (right.urlScore !== left.urlScore) return right.urlScore - left.urlScore
  return left.order - right.order || left.url.localeCompare(right.url)
}

async function discoverCandidates(input: {
  initialTasks: readonly SitemapTask[]
  allowlist: SiteAllowlist
  allowedSitemapOrigins: ReadonlySet<string>
  query: SearchQuery
  options: ResolvedSiteOptions
  signal: AbortSignal
  diagnostics: ProviderDiagnostic[]
}): Promise<Candidate[]> {
  const queue = [...input.initialTasks]
  const seen = new Set<string>()
  const pages = new Map<string, Candidate>()
  let fetchedSitemaps = 0
  let outOfScope = 0
  let truncated = false

  while (queue.length > 0 && fetchedSitemaps < input.options.maxSitemaps) {
    const task = queue.shift()
    if (task === undefined || seen.has(task.url)) continue
    seen.add(task.url)
    fetchedSitemaps += 1
    const started = Date.now()
    try {
      const fetched = await fetchText(task.url, {
        signal: input.signal,
        timeoutMs: input.options.timeoutMs,
        maxBytes: input.options.maxResponseBytes,
        maxRedirects: input.options.maxRedirects,
        userAgent: input.options.userAgent,
        allowInsecureLocalhost: input.options.allowInsecureLocalhost,
        validateUrl: url => isSitemapUrlInScope(url, input.allowlist, input.query, input.allowedSitemapOrigins),
      })

      if (task.kind === 'robots') {
        const declarations = fetched.body
          .split(/\r?\n/)
          .map(line => /^\s*sitemap\s*:\s*(\S+)\s*$/i.exec(line)?.[1])
          .filter((value): value is string => value !== undefined)
        if (declarations.length === 0) {
          input.diagnostics.push(diagnostic('info', 'site_robots_no_sitemaps', 'robots.txt declared no sitemap URLs', { url: task.url }))
        }
        for (const declaration of declarations) {
          const child = canonicalHttpUrl(declaration, fetched.url)
          if (child === undefined || !isSitemapUrlInScope(new URL(child), input.allowlist, input.query, input.allowedSitemapOrigins)) {
            outOfScope += 1
            continue
          }
          if (task.depth <= input.options.maxSitemapDepth) queue.push({ url: child, depth: task.depth, kind: 'sitemap', automatic: false })
        }
        continue
      }

      const parsed = parseSitemap(fetched.body, input.options.maxCandidates)
      if (parsed === undefined) {
        input.diagnostics.push(diagnostic('warn', 'site_sitemap_invalid', 'Sitemap response is not valid supported XML', { url: task.url }))
        continue
      }
      if (parsed.truncated) {
        input.diagnostics.push(diagnostic('warn', 'site_sitemap_entry_limit', `Sitemap exceeded ${input.options.maxCandidates} entries`, { url: task.url }))
      }

      if (parsed.kind === 'index') {
        for (const entry of parsed.entries) {
          const child = canonicalHttpUrl(entry.url, fetched.url)
          if (child === undefined || !isSitemapUrlInScope(new URL(child), input.allowlist, input.query, input.allowedSitemapOrigins)) {
            outOfScope += 1
            continue
          }
          if (task.depth >= input.options.maxSitemapDepth) continue
          queue.push({ url: child, depth: task.depth + 1, kind: 'sitemap', automatic: false })
        }
        continue
      }

      for (const entry of parsed.entries) {
        const page = canonicalHttpUrl(entry.url, fetched.url)
        if (page === undefined || !isUrlInScope(new URL(page), input.allowlist, input.query)) {
          outOfScope += 1
          continue
        }
        if (!pages.has(page)) {
          pages.set(page, {
            url: page,
            source: 'sitemap',
            sitemap: task.url,
            ...(entry.lastmod === undefined ? {} : { lastmod: entry.lastmod }),
            order: pages.size,
          })
        }
        if (pages.size >= input.options.maxCandidates) {
          truncated = true
          break
        }
      }
    } catch (error) {
      const code = error instanceof SiteHttpError ? error.code : 'network_error'
      const status = error instanceof SiteHttpError ? error.status : undefined
      const level: ProviderDiagnostic['level'] = code === 'aborted'
        ? 'error'
        : task.automatic && status === 404
          ? 'info'
          : 'warn'
      input.diagnostics.push(diagnostic(level, `site_${task.kind}_${code}`, error instanceof Error ? error.message : String(error), {
        url: task.url,
        durationMs: Date.now() - started,
        ...(status === undefined ? {} : { status }),
        ...(error instanceof SiteHttpError && error.redirectTo !== undefined ? { redirectTo: error.redirectTo } : {}),
      }))
      if (code === 'aborted') break
    }
  }

  if (queue.length > 0 && fetchedSitemaps >= input.options.maxSitemaps) {
    input.diagnostics.push(diagnostic('warn', 'site_sitemap_limit', `Stopped after ${fetchedSitemaps} sitemap requests`, { remaining: queue.length }))
  }
  if (truncated) {
    input.diagnostics.push(diagnostic('warn', 'site_candidate_limit', `Stopped after ${input.options.maxCandidates} candidate URLs`))
  }
  if (outOfScope > 0) {
    input.diagnostics.push(diagnostic('info', 'site_scope_filtered', `Skipped ${outOfScope} URLs outside the configured site scope`, { skipped: outOfScope }))
  }
  return [...pages.values()]
}

async function mapLimited<T, R>(
  items: readonly T[],
  concurrency: number,
  task: (item: T, index: number) => Promise<R>,
): Promise<Array<R | undefined>> {
  const results: Array<R | undefined> = new Array(items.length)
  let next = 0
  const worker = async (): Promise<void> => {
    while (true) {
      const index = next
      next += 1
      if (index >= items.length) return
      const item = items[index]
      if (item === undefined) continue
      results[index] = await task(item, index)
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, () => worker()))
  return results
}

async function enrichCandidate(input: {
  candidate: RankedCandidate
  terms: readonly string[]
  queryText: string
  allowlist: SiteAllowlist
  query: SearchQuery
  options: ResolvedSiteOptions
  signal: AbortSignal
  diagnostics: ProviderDiagnostic[]
}): Promise<SearchEvidence | undefined> {
  if (input.signal.aborted) return undefined
  const started = Date.now()
  try {
    const fetched = await fetchText(input.candidate.url, {
      signal: input.signal,
      timeoutMs: input.options.timeoutMs,
      maxBytes: input.options.maxResponseBytes,
      maxRedirects: input.options.maxRedirects,
      userAgent: input.options.userAgent,
      allowInsecureLocalhost: input.options.allowInsecureLocalhost,
      validateUrl: url => isUrlInScope(url, input.allowlist, input.query),
    })
    const contentType = fetched.contentType.toLocaleLowerCase()
    if (contentType.length > 0 && !/text\/html|application\/xhtml\+xml|text\/plain/.test(contentType)) {
      input.diagnostics.push(diagnostic('warn', 'site_page_unsupported_content_type', `Skipped unsupported page content type: ${fetched.contentType}`, {
        url: input.candidate.url,
      }))
      return undefined
    }

    const extracted = extractReadableDocument(fetched.body, input.options.maxContentChars)
    if (extracted.text.length === 0) {
      input.diagnostics.push(diagnostic('warn', 'site_page_empty_content', 'Page contained no extractable readable text', { url: input.candidate.url }))
      return undefined
    }

    const title = extracted.title ?? titleFromUrl(new URL(fetched.url))
    const haystack = `${title}\n${extracted.text}`.toLocaleLowerCase()
    const matchedTerms = input.terms.filter(term => haystack.includes(term))
    if (matchedTerms.length === 0) return undefined

    const titleMatches = input.terms.filter(term => title.toLocaleLowerCase().includes(term)).length
    const contentMatches = input.terms.filter(term => extracted.text.toLocaleLowerCase().includes(term)).length
    const phrase = input.queryText.toLocaleLowerCase().trim()
    const phraseBonus = phrase.length > 0 && haystack.includes(phrase) ? 3 : 0
    const score = input.candidate.urlScore + titleMatches * 4 + contentMatches * 1.5 + phraseBonus

    return buildEvidence({
      candidate: input.candidate,
      finalUrl: canonicalUrl(fetched.url) ?? fetched.url,
      title,
      content: extracted.text,
      matchedTerms,
      score,
      redirected: fetched.redirected,
      redirectChain: fetched.redirectChain,
      includeContent: input.query.filters?.includeContent ?? input.options.includeContent,
      maxSnippetChars: input.options.maxSnippetChars,
    })
  } catch (error) {
    const code = error instanceof SiteHttpError ? error.code : 'network_error'
    input.diagnostics.push(diagnostic(code === 'aborted' ? 'error' : 'warn', `site_page_${code}`, error instanceof Error ? error.message : String(error), {
      url: input.candidate.url,
      durationMs: Date.now() - started,
      ...(error instanceof SiteHttpError && error.status !== undefined ? { status: error.status } : {}),
      ...(error instanceof SiteHttpError && error.redirectTo !== undefined ? { redirectTo: error.redirectTo } : {}),
    }))
    return undefined
  }
}

function automaticSitemapTasks(domains: readonly string[], urls: readonly string[]): SitemapTask[] {
  const origins = new Set<string>()
  for (const value of urls) {
    const url = parseHttpUrl(value)
    if (url !== undefined) origins.add(url.origin)
  }
  for (const value of domains) {
    const rule = normalizeDomainRule(value)
    if (rule === undefined) continue
    const loopback = rule.hostname === 'localhost' || rule.hostname === '127.0.0.1' || rule.hostname === '::1'
    const scheme = loopback ? 'http' : 'https'
    const hostname = rule.hostname.includes(':') ? `[${rule.hostname}]` : rule.hostname
    const host = rule.port === '' ? hostname : `${hostname}:${rule.port}`
    origins.add(`${scheme}://${host}`)
  }
  const tasks: SitemapTask[] = []
  for (const origin of origins) {
    tasks.push({ url: `${origin}/sitemap.xml`, depth: 0, kind: 'sitemap', automatic: true })
    tasks.push({ url: `${origin}/robots.txt`, depth: 0, kind: 'robots', automatic: true })
  }
  return tasks
}

export function createSiteProvider(options: SiteProviderOptions = {}): SearchProvider {
  return {
    id: SITE_PROVIDER_ID,
    kinds: ['site'],
    async search(query: SearchQuery, context: SearchContext): Promise<ProviderResult> {
      const started = Date.now()
      const resolved = resolveSiteOptions(options, context.config)
      const diagnostics: ProviderDiagnostic[] = resolved.warnings.map(message => diagnostic('warn', 'site_invalid_config', message))

      if (context.signal.aborted) {
        diagnostics.push(diagnostic('error', 'site_aborted', 'Site search was aborted'))
        return { items: [], diagnostics }
      }

      const terms = queryTerms(query.text)
      if (terms.length === 0) {
        diagnostics.push(diagnostic('info', 'site_empty_query', 'Site query contained no searchable terms'))
        return { items: [], diagnostics }
      }

      let domains = resolved.domains
      const urls = resolved.urls
      if (domains.length === 0 && urls.length === 0 && resolved.sitemaps.length > 0) {
        domains = domainsFromUrls(resolved.sitemaps)
      }
      const allowlist = createAllowlist(domains, urls)
      if (allowlist.domains.length === 0 && allowlist.urls.length === 0) {
        diagnostics.push(diagnostic('warn', 'site_allowlist_required', 'Configure at least one allowed site domain or URL prefix'))
        return { items: [], diagnostics }
      }
      const allowedSitemapOrigins = sitemapOrigins(allowlist)

      const validDomainCount = domains.filter(value => normalizeDomainRule(value) !== undefined).length
      const validUrlCount = urls.filter(value => normalizeUrlRule(value) !== undefined).length
      if (validDomainCount !== domains.length) {
        diagnostics.push(diagnostic('warn', 'site_invalid_domain', 'One or more configured domains were invalid', { invalid: domains.length - validDomainCount }))
      }
      if (validUrlCount !== urls.length) {
        diagnostics.push(diagnostic('warn', 'site_invalid_url', 'One or more configured URL prefixes were invalid', { invalid: urls.length - validUrlCount }))
      }

      const initialTasks: SitemapTask[] = []
      for (const value of resolved.sitemaps) {
        const sitemap = canonicalHttpUrl(value)
        if (sitemap === undefined) {
          diagnostics.push(diagnostic('warn', 'site_invalid_sitemap_url', 'Sitemap URL must be HTTP(S) and must not contain credentials', { value }))
          continue
        }
        if (!isSitemapUrlInScope(new URL(sitemap), allowlist, query, allowedSitemapOrigins)) {
          diagnostics.push(diagnostic('warn', 'site_sitemap_out_of_scope', 'Skipped sitemap URL outside the configured site scope', { url: sitemap }))
          continue
        }
        initialTasks.push({ url: sitemap, depth: 0, kind: 'sitemap', automatic: false })
      }
      if (initialTasks.length === 0) initialTasks.push(...automaticSitemapTasks(domains, urls))

      const candidates = new Map<string, Candidate>()
      for (const value of urls) {
        const page = canonicalHttpUrl(value)
        if (page === undefined || !isUrlInScope(new URL(page), allowlist, query)) continue
        candidates.set(page, { url: page, source: 'configured', order: candidates.size })
      }

      if (initialTasks.length > 0) {
        const discovered = await discoverCandidates({
          initialTasks,
          allowlist,
          allowedSitemapOrigins,
          query,
          options: resolved,
          signal: context.signal,
          diagnostics,
        })
        for (const candidate of discovered) {
          if (!candidates.has(candidate.url)) candidates.set(candidate.url, { ...candidate, order: candidates.size })
          if (candidates.size >= resolved.maxCandidates) break
        }
      }

      if (context.signal.aborted) {
        diagnostics.push(diagnostic('error', 'site_aborted', 'Site search was aborted'))
        return { items: [], diagnostics }
      }
      if (candidates.size === 0) {
        diagnostics.push(diagnostic('info', 'site_no_results', 'No candidate site pages were discovered', {
          terms,
          durationMs: Date.now() - started,
        }))
        return { items: [], diagnostics }
      }

      const ranked = [...candidates.values()]
        .slice(0, resolved.maxCandidates)
        .map((candidate) => {
          const url = new URL(candidate.url)
          return { ...candidate, urlScore: scoreUrl(url, terms, query.text) }
        })
        .sort(compareCandidates)

      const fetchCount = Math.min(resolved.maxPageFetches, ranked.length)
      if (ranked.length > fetchCount) {
        diagnostics.push(diagnostic('info', 'site_page_limit', `Fetched ${fetchCount} of ${ranked.length} candidate pages`, {
          fetched: fetchCount,
          candidates: ranked.length,
        }))
      }

      const enriched = await mapLimited(ranked.slice(0, fetchCount), resolved.concurrency, candidate =>
        enrichCandidate({
          candidate,
          terms,
          queryText: query.text,
          allowlist,
          query,
          options: resolved,
          signal: context.signal,
          diagnostics,
        }),
      )
      const items = enriched
        .filter((item): item is SearchEvidence => item !== undefined)
        .sort((left, right) => right.score - left.score || left.title.localeCompare(right.title))
      const rawLimit = query.limit
      const limit = typeof rawLimit === 'number' && Number.isFinite(rawLimit)
        ? Math.max(1, Math.min(50, Math.floor(rawLimit)))
        : 10
      const selected = items.slice(0, limit)
      if (items.length > selected.length) {
        diagnostics.push(diagnostic('info', 'site_result_limit', `Returned ${selected.length} of ${items.length} matching pages`))
      }
      if (selected.length === 0) {
        diagnostics.push(diagnostic('info', 'site_no_results', 'No fetched site page matched the query', {
          terms,
          candidates: ranked.length,
          fetched: fetchCount,
          durationMs: Date.now() - started,
        }))
      }
      return { items: selected, diagnostics }
    },
  }
}

export default SITE_PROVIDER_ID
