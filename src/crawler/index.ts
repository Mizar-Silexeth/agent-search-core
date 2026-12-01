import { createHash } from 'node:crypto'
import type { EvidenceCitation } from '../types.js'
import { SqliteFrontier } from './frontier.js'
import { CrawlerHttpError, fetchResource } from './http.js'
import type { FetchedResource } from './http.js'
import { extractCrawlDocument } from './html.js'
import { assertUrlNetworkPolicy, CrawlerNetworkPolicyError } from './network.js'
import { parseRobots } from './robots.js'
import type { RobotsPolicy } from './robots.js'
import type {
  BrowserRenderer,
  CrawlDiagnostic,
  CrawlDocument,
  CrawlItemResult,
  CrawlJob,
  CrawlRequestOptions,
  CrawlResult,
  CrawlStats,
  CrawlerOptions,
  FrontierEntry,
} from './types.js'
import { canonicalHttpUrl, hostKey, parseHttpUrl, titleFromUrl } from './url.js'

export type {
  BrowserRenderRequest,
  BrowserRenderResult,
  BrowserRenderer,
  CrawlDiagnostic,
  CrawlDocument,
  CrawlItemResult,
  CrawlItemState,
  CrawlJob,
  CrawlRequestOptions,
  CrawlResult,
  CrawlState,
  CrawlStats,
  CrawlerOptions,
  FrontierEntry,
} from './types.js'
export { SqliteFrontier } from './frontier.js'
export { parseRobots } from './robots.js'
export { classifyIpAddress, assertUrlNetworkPolicy } from './network.js'
export { extractCrawlDocument } from './html.js'
export { createPlaywrightRenderer } from './browser.js'
export type { PlaywrightRendererOptions } from './browser.js'

interface ResolvedCrawlerOptions {
  readonly dbPath: string
  readonly userAgent: string
  readonly timeoutMs: number
  readonly maxResponseBytes: number
  readonly maxRedirects: number
  readonly maxPages: number
  readonly maxDepth: number
  readonly perHostDelayMs: number
  readonly concurrency: number
  readonly allowInsecureLocalhost: boolean
  readonly respectRobots: boolean
  readonly followLinks: boolean
  readonly renderer: BrowserRenderer | undefined
  readonly render: boolean
  readonly browserTimeoutMs: number
  readonly maxContentChars: number
  readonly maxLinksPerPage: number
  readonly fetchImpl: typeof fetch | undefined
}

interface MutableCrawlStats {
  fetched: number
  indexed: number
  duplicates: number
  notModified: number
  blocked: number
  failed: number
  skipped: number
}

interface RobotsCacheEntry {
  readonly policy: RobotsPolicy
  readonly expiresAt: number
}

const DEFAULTS = {
  dbPath: ':memory:',
  userAgent: 'agent-search-core-crawler/0.1 (+local-first)',
  timeoutMs: 8_000,
  maxResponseBytes: 2_000_000,
  maxRedirects: 5,
  maxPages: 100,
  maxDepth: 3,
  perHostDelayMs: 250,
  concurrency: 4,
  allowInsecureLocalhost: false,
  respectRobots: true,
  followLinks: true,
  render: false,
  browserTimeoutMs: 15_000,
  maxContentChars: 50_000,
  maxLinksPerPage: 100,
} as const

const ALLOW_ALL: RobotsPolicy = { isAllowed: () => true, crawlDelayMs: 0 }
const DENY_ALL: RobotsPolicy = { isAllowed: () => false, crawlDelayMs: 0 }

function integer(value: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.max(min, Math.min(max, Math.floor(value)))
}

function resolveOptions(options: CrawlerOptions): ResolvedCrawlerOptions {
  return {
    dbPath: options.dbPath ?? DEFAULTS.dbPath,
    userAgent: options.userAgent ?? DEFAULTS.userAgent,
    timeoutMs: integer(options.timeoutMs, DEFAULTS.timeoutMs, 1, 120_000),
    maxResponseBytes: integer(options.maxResponseBytes ?? options.maxBytes, DEFAULTS.maxResponseBytes, 1_024, 50 * 1024 * 1024),
    maxRedirects: integer(options.maxRedirects, DEFAULTS.maxRedirects, 0, 10),
    maxPages: integer(options.maxPages, DEFAULTS.maxPages, 1, 10_000),
    maxDepth: integer(options.maxDepth ?? options.depth, DEFAULTS.maxDepth, 0, 20),
    perHostDelayMs: integer(options.perHostDelayMs, DEFAULTS.perHostDelayMs, 0, 60_000),
    concurrency: integer(options.concurrency, DEFAULTS.concurrency, 1, 32),
    allowInsecureLocalhost: options.allowInsecureLocalhost ?? DEFAULTS.allowInsecureLocalhost,
    respectRobots: options.respectRobots ?? DEFAULTS.respectRobots,
    followLinks: options.followLinks ?? DEFAULTS.followLinks,
    renderer: options.renderer,
    render: options.render ?? DEFAULTS.render,
    browserTimeoutMs: integer(options.browserTimeoutMs, DEFAULTS.browserTimeoutMs, 1, 120_000),
    maxContentChars: integer(options.maxContentChars ?? options.maxChars, DEFAULTS.maxContentChars, 100, 200_000),
    maxLinksPerPage: integer(options.maxLinksPerPage, DEFAULTS.maxLinksPerPage, 0, 5_000),
    fetchImpl: options.fetchImpl,
  }
}

function diagnostic(
  level: CrawlDiagnostic['level'],
  code: string,
  message: string,
  details: { readonly url?: string; readonly durationMs?: number; readonly metadata?: Readonly<Record<string, unknown>> } = {},
): CrawlDiagnostic {
  return {
    level,
    code,
    message,
    ...(details.url === undefined ? {} : { url: details.url }),
    ...(details.durationMs === undefined ? {} : { durationMs: details.durationMs }),
    ...(details.metadata === undefined ? {} : { metadata: details.metadata }),
  }
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error('The operation was aborted')
}

function raceWithSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortError(signal))
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => {
      signal.removeEventListener('abort', onAbort)
      reject(abortError(signal))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      value => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      error => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.reject(abortError(signal))
  if (ms <= 0) return Promise.resolve()
  return new Promise((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(abortError(signal))
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

async function mapLimited<T, R>(
  items: readonly T[],
  concurrency: number,
  task: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = new Array(items.length)
  let next = 0
  const worker = async (): Promise<void> => {
    while (true) {
      const index = next
      next += 1
      if (index >= items.length) return
      const item = items[index]
      if (item === undefined) continue
      results[index] = await task(item)
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, () => worker()))
  return results
}

function contentHash(content: string): string {
  return createHash('sha256').update(content).digest('hex')
}

function citationFor(title: string, content: string): EvidenceCitation[] {
  if (content.length === 0) return []
  const quote = content.slice(0, Math.min(240, content.length))
  return [{ quote, start: 0, end: quote.length, locator: title }]
}

export class Crawler {
  readonly #options: ResolvedCrawlerOptions
  readonly #frontier: SqliteFrontier
  readonly #robotsCache = new Map<string, RobotsCacheEntry>()
  readonly #robotsPending = new Map<string, Promise<RobotsPolicy>>()

  constructor(options: CrawlerOptions = {}) {
    this.#options = resolveOptions(options)
    this.#frontier = new SqliteFrontier(this.#options.dbPath)
  }

  enqueue(url: string, options: { readonly depth?: number; readonly priority?: number; readonly force?: boolean } = {}): string {
    const result = this.#frontier.enqueue(url, options)
    if (result === 'invalid') throw new Error(`Invalid crawl URL: ${url}`)
    return result
  }

  async crawl(seeds: readonly string[] | string, request: CrawlRequestOptions = {}): Promise<CrawlResult> {
    const signal = request.signal ?? new AbortController().signal
    const maxPages = integer(request.maxPages, this.#options.maxPages, 1, 10_000)
    const maxDepth = integer(request.maxDepth ?? request.depth, this.#options.maxDepth, 0, 20)
    const followLinks = request.followLinks ?? this.#options.followLinks
    const force = request.force ?? false
    const items: CrawlItemResult[] = []
    const diagnostics: CrawlDiagnostic[] = []
    const stats: MutableCrawlStats = {
      fetched: 0,
      indexed: 0,
      duplicates: 0,
      notModified: 0,
      blocked: 0,
      failed: 0,
      skipped: 0,
    }

    const seedList = typeof seeds === 'string' ? [seeds] : seeds
    for (const seed of seedList) {
      const url = canonicalHttpUrl(seed)
      if (url === undefined) {
        diagnostics.push(diagnostic('warn', 'crawl_invalid_seed', 'Seed must be an HTTP(S) URL without credentials', { metadata: { value: seed } }))
        continue
      }
      const result = this.#frontier.enqueue(url, { depth: 0, priority: 100, force })
      const existing = this.#frontier.get(url)
      if (result === 'exists' && !force && existing !== undefined && existing.state !== 'pending' && existing.state !== 'fetching') {
        stats.skipped += 1
        items.push({ url, state: 'skipped' })
      }
    }

    let processed = 0
    while (processed < maxPages && !signal.aborted) {
      const remaining = maxPages - processed
      const batch = this.#frontier.claim(Math.min(this.#options.concurrency * 2, remaining))
      if (batch.length === 0) break
      const completed = await mapLimited(batch, this.#options.concurrency, job =>
        this.#processJob({ job, signal, maxDepth, followLinks, stats, diagnostics }),
      )
      items.push(...completed)
      processed += batch.length
    }

    if (signal.aborted) {
      diagnostics.push(diagnostic('error', 'crawl_aborted', 'Crawl was aborted'))
    } else if (items.length === 0) {
      diagnostics.push(diagnostic('info', 'crawl_no_work', 'No pending crawl jobs were available'))
    }

    const counts = this.#frontier.stateCounts()
    const discovered = counts.pending + counts.fetching + counts.indexed + counts.failed + counts.blocked
    const documents = items.flatMap(item => item.document === undefined ? [] : [item.document])
    return {
      documents,
      items,
      diagnostics,
      stats: { discovered, ...stats },
    }
  }

  async crawlUrl(url: string, request: CrawlRequestOptions = {}): Promise<CrawlResult> {
    return this.crawl([url], request)
  }

  async run(request: CrawlRequestOptions = {}): Promise<CrawlResult> {
    return this.crawl([], request)
  }

  stats(): { total: number; pending: number; fetching: number; indexed: number; failed: number; blocked: number } {
    const counts = this.#frontier.stateCounts()
    return {
      total: counts.pending + counts.fetching + counts.indexed + counts.failed + counts.blocked,
      ...counts,
    }
  }

  close(): void {
    this.#frontier.close()
  }

  async #waitForHost(host: string, delayMs: number, signal: AbortSignal): Promise<void> {
    const reservedAt = this.#frontier.reserveHost(host, Date.now(), delayMs)
    const wait = reservedAt - Date.now()
    if (wait > 0) await sleep(wait, signal)
  }

  async #getRobots(url: URL, signal: AbortSignal, diagnostics: CrawlDiagnostic[]): Promise<RobotsPolicy> {
    if (!this.#options.respectRobots) return ALLOW_ALL
    const origin = url.origin
    const cached = this.#robotsCache.get(origin)
    if (cached !== undefined && cached.expiresAt > Date.now()) return cached.policy
    const pending = this.#robotsPending.get(origin)
    if (pending !== undefined) return pending

    const load = this.#loadRobots(url, signal, diagnostics)
    this.#robotsPending.set(origin, load)
    try {
      return await load
    } finally {
      this.#robotsPending.delete(origin)
    }
  }

  async #loadRobots(url: URL, signal: AbortSignal, diagnostics: CrawlDiagnostic[]): Promise<RobotsPolicy> {
    const robotsUrl = new URL('/robots.txt', url).toString()
    const started = Date.now()
    try {
      await this.#waitForHost(hostKey(url), this.#options.perHostDelayMs, signal)
      const response = await fetchResource(robotsUrl, {
        signal,
        timeoutMs: this.#options.timeoutMs,
        maxBytes: this.#options.maxResponseBytes,
        maxRedirects: this.#options.maxRedirects,
        userAgent: this.#options.userAgent,
        allowInsecureLocalhost: this.#options.allowInsecureLocalhost,
        fetchImpl: this.#options.fetchImpl,
        accept: 'text/plain,application/xml,text/html;q=0.9,*/*;q=0.1',
      })
      const policy = parseRobots(response.body, this.#options.userAgent)
      this.#robotsCache.set(url.origin, { policy, expiresAt: Date.now() + 24 * 60 * 60 * 1_000 })
      return policy
    } catch (error) {
      if (signal.aborted) throw error
      const status = error instanceof CrawlerHttpError ? error.status : undefined
      const code = error instanceof CrawlerHttpError ? error.code : 'network_error'
      if (status !== undefined && status >= 400 && status < 500) {
        this.#robotsCache.set(url.origin, { policy: ALLOW_ALL, expiresAt: Date.now() + 24 * 60 * 60 * 1_000 })
        return ALLOW_ALL
      }
      this.#robotsCache.set(url.origin, { policy: DENY_ALL, expiresAt: Date.now() + 5 * 60 * 1_000 })
      diagnostics.push(diagnostic('warn', 'crawl_robots_unavailable', error instanceof Error ? error.message : String(error), {
        url: robotsUrl,
        durationMs: Date.now() - started,
        ...(status === undefined ? {} : { metadata: { status } }),
      }))
      return DENY_ALL
    }
  }

  async #processJob(input: {
    job: FrontierEntry
    signal: AbortSignal
    maxDepth: number
    followLinks: boolean
    stats: MutableCrawlStats
    diagnostics: CrawlDiagnostic[]
  }): Promise<CrawlItemResult> {
    const { job, signal, stats, diagnostics } = input
    const started = Date.now()
    let pageRequestStarted = false
    let usedBrowser = false
    let browserTitle: string | undefined
    const validatedUrls = new Set<string>()
    const headers: Record<string, string> = {}
    if (job.etag !== undefined) headers['if-none-match'] = job.etag
    if (job.lastModified !== undefined) headers['if-modified-since'] = job.lastModified

    const validatePageRequest = async (url: URL, requestSignal: AbortSignal): Promise<void> => {
      const key = url.toString()
      if (validatedUrls.has(key)) return
      try {
        await assertUrlNetworkPolicy(url, { allowInsecureLocalhost: this.#options.allowInsecureLocalhost }, requestSignal)
      } catch (error) {
        if (error instanceof CrawlerNetworkPolicyError) {
          throw new CrawlerHttpError('redirect_blocked', error.message, { url: url.toString() })
        }
        throw error
      }
      const policy = await this.#getRobots(url, requestSignal, diagnostics)
      if (!policy.isAllowed(url)) {
        throw new CrawlerHttpError('robots_blocked', `robots.txt disallows ${url.toString()}`, { url: url.toString() })
      }
      await this.#waitForHost(hostKey(url), Math.max(this.#options.perHostDelayMs, policy.crawlDelayMs), requestSignal)
      validatedUrls.add(key)
      if (!pageRequestStarted) {
        pageRequestStarted = true
        stats.fetched += 1
      }
    }

    try {
      let response: FetchedResource | undefined
      if (this.#options.render) {
        if (this.#options.renderer === undefined) {
          diagnostics.push(diagnostic('warn', 'crawl_browser_unavailable', 'Browser rendering was requested but no renderer was injected'))
        } else {
          try {
            await validatePageRequest(new URL(job.url), signal)
            const browserTimeout = AbortSignal.timeout(this.#options.browserTimeoutMs)
            const browserSignal = AbortSignal.any([signal, browserTimeout])
            const rendered = await raceWithSignal(this.#options.renderer.render({
              url: job.url,
              signal: browserSignal,
              timeoutMs: this.#options.browserTimeoutMs,
              maxBytes: this.#options.maxResponseBytes,
              userAgent: this.#options.userAgent,
              validateUrl: url => validatePageRequest(url, browserSignal),
            }), browserSignal)
            if (Buffer.byteLength(rendered.html, 'utf8') > this.#options.maxResponseBytes) {
              throw new Error(`Rendered HTML exceeds ${this.#options.maxResponseBytes} bytes`)
            }
            if ((rendered.status ?? 200) >= 400) throw new Error(`Rendered page returned HTTP ${rendered.status ?? 200}`)
            const renderedUrl = canonicalHttpUrl(rendered.finalUrl) ?? rendered.finalUrl
            await validatePageRequest(new URL(renderedUrl), signal)
            response = {
              url: renderedUrl,
              status: rendered.status ?? 200,
              body: rendered.html,
              contentType: 'text/html; charset=utf-8',
              redirected: renderedUrl !== job.url,
              redirectChain: renderedUrl === job.url ? [job.url] : [job.url, renderedUrl],
            }
            browserTitle = rendered.title
            usedBrowser = true
          } catch (error) {
            if (signal.aborted) throw error
            diagnostics.push(diagnostic('warn', 'crawl_browser_render_failed', error instanceof Error ? error.message : String(error), {
              url: job.url,
              durationMs: Date.now() - started,
            }))
            validatedUrls.clear()
          }
        }
      }

      if (!usedBrowser) {
        response = await fetchResource(job.url, {
          signal,
          timeoutMs: this.#options.timeoutMs,
          maxBytes: this.#options.maxResponseBytes,
          maxRedirects: this.#options.maxRedirects,
          userAgent: this.#options.userAgent,
          allowInsecureLocalhost: this.#options.allowInsecureLocalhost,
          fetchImpl: this.#options.fetchImpl,
          headers,
          beforeRequest: validatePageRequest,
        })
      }

      if (response === undefined) throw new Error('Crawl did not produce a fetch or render response')

      if (response.status === 304) {
        this.#frontier.complete(job.url, {
          state: 'indexed',
          status: 304,
          etag: job.etag,
          lastModified: job.lastModified,
          contentHash: job.contentHash,
        })
        stats.notModified += 1
        return { url: job.url, state: 'not-modified' }
      }

      const contentType = response.contentType.toLowerCase()
      if (contentType.length > 0 && !/text\/html|application\/xhtml\+xml|text\/plain/.test(contentType)) {
        throw new Error(`Unsupported content type: ${response.contentType}`)
      }

      const extracted = extractCrawlDocument(
        response.body,
        response.url,
        this.#options.maxContentChars,
        this.#options.maxLinksPerPage,
      )
      if (extracted.content.length === 0) throw new Error('Page contained no extractable readable text')
      const finalUrl = canonicalHttpUrl(response.url) ?? response.url
      const title = extracted.title ?? browserTitle ?? titleFromUrl(new URL(finalUrl))
      const hash = contentHash(extracted.content)
      const duplicate = this.#frontier.registerContentHash(job.url, job.contentHash, hash)

      if (input.followLinks && job.depth < input.maxDepth) {
        const finalHost = hostKey(new URL(finalUrl))
        for (const link of extracted.links) {
          const parsed = parseHttpUrl(link)
          if (parsed === undefined || hostKey(parsed) !== finalHost) continue
          this.#frontier.enqueue(link, { depth: job.depth + 1, priority: Math.max(0, job.priority - 1) })
        }
      }

      if (duplicate.duplicate) {
        this.#frontier.complete(job.url, {
          state: 'indexed',
          status: response.status,
          etag: response.etag,
          lastModified: response.lastModified,
          contentHash: hash,
          duplicateOf: duplicate.originalUrl,
        })
        stats.duplicates += 1
        return { url: job.url, state: 'duplicate', duplicateOf: duplicate.originalUrl }
      }

      const document: CrawlDocument = {
        url: job.url,
        finalUrl,
        title,
        content: extracted.content,
        language: extracted.language,
        contentHash: hash,
        citations: citationFor(title, extracted.content),
        metadata: {
          contentType: response.contentType,
          renderer: usedBrowser ? 'browser' : 'static',
          depth: job.depth,
          redirected: response.redirected,
          ...(response.etag === undefined ? {} : { etag: response.etag }),
          ...(response.lastModified === undefined ? {} : { lastModified: response.lastModified }),
          ...(response.redirected ? { redirectChain: response.redirectChain } : {}),
          linksDiscovered: extracted.links.length,
        },
      }
      this.#frontier.complete(job.url, {
        state: 'indexed',
        status: response.status,
        etag: response.etag,
        lastModified: response.lastModified,
        contentHash: hash,
      })
      stats.indexed += 1
      return { url: job.url, state: 'indexed', document }
    } catch (error) {
      const code = error instanceof CrawlerHttpError ? error.code : signal.aborted ? 'aborted' : 'crawl_error'
      const state = code === 'robots_blocked' || code === 'redirect_blocked' ? 'blocked' : 'failed'
      const status = error instanceof CrawlerHttpError ? error.status : undefined
      const message = error instanceof Error ? error.message : String(error)
      this.#frontier.complete(job.url, { state, status, error: message })
      if (state === 'blocked') stats.blocked += 1
      else stats.failed += 1
      const itemDiagnostic = diagnostic(code === 'aborted' ? 'error' : 'warn', `crawl_${code}`, message, {
        url: job.url,
        durationMs: Date.now() - started,
        ...(status === undefined ? {} : { metadata: { status } }),
        ...(error instanceof CrawlerHttpError && error.redirectTo !== undefined ? { metadata: { status, redirectTo: error.redirectTo } } : {}),
      })
      diagnostics.push(itemDiagnostic)
      return { url: job.url, state, diagnostic: itemDiagnostic }
    }
  }
}

export function createCrawler(options: CrawlerOptions = {}): Crawler {
  return new Crawler(options)
}

export async function crawlUrl(
  url: string,
  options: CrawlerOptions & CrawlRequestOptions = {},
): Promise<CrawlResult> {
  const crawler = createCrawler(options)
  try {
    return await crawler.crawlUrl(url, options)
  } finally {
    crawler.close()
  }
}

export async function crawl(
  url: string,
  options: CrawlerOptions & CrawlRequestOptions = {},
): Promise<CrawlResult> {
  return crawlUrl(url, options)
}

export function crawlStatus(): { available: true; state: 'ready'; persistent: false } {
  return { available: true, state: 'ready', persistent: false }
}

export default createCrawler
