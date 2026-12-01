import { lookup } from 'node:dns/promises'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import type { IncomingHttpHeaders } from 'node:http'
import type { LookupFunction } from 'node:net'
import { assertUrlNetworkPolicy, classifyIpAddress } from '../crawler/network.js'
import {
  SearchOrchestrator,
  createArxivProvider,
  createDocsProvider,
  createGithubProvider,
  createKnowledgeProvider,
  createNewsProvider,
  createNpmProvider,
  createSecurityProvider,
  createSiteProvider,
} from '../index.js'
import type { SearchContext, SearchProvider, SearchQuery } from '../types.js'
import { canonicalUrl } from '../util.js'

export interface RuntimeOptions {
  readonly maxChars?: number
  readonly defaultLimit?: number
  readonly maxConcurrency?: number
  readonly deadlineMs?: number
  readonly maxTotalItems?: number
  readonly maxDiagnostics?: number
}

export function createDefaultOrchestrator(options: RuntimeOptions = {}): SearchOrchestrator {
  const factories = [
    createGithubProvider,
    createNpmProvider,
    createArxivProvider,
    createDocsProvider,
    createSecurityProvider,
    createNewsProvider,
    createSiteProvider,
    createKnowledgeProvider,
  ]
  const providers: SearchProvider[] = []
  for (const factory of factories) {
    try { providers.push(factory()) } catch { /* optional provider stays isolated */ }
  }
  return new SearchOrchestrator(providers, options)
}

export function coreContext(signal: AbortSignal, requestId = 'interface'): SearchContext {
  return { signal, now: new Date(), requestId, config: {} }
}

interface PinnedAddress {
  readonly address: string
  readonly family: number
}

interface PinnedResponse {
  readonly status: number
  readonly headers: IncomingHttpHeaders
  readonly body: Uint8Array
}

function unbracketHost(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname
}

async function resolvePinnedAddresses(url: URL, signal: AbortSignal): Promise<readonly PinnedAddress[]> {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('only http and https URLs are allowed')
  if (url.username !== '' || url.password !== '') throw new Error('credentials in URLs are not allowed')
  await assertUrlNetworkPolicy(url, { allowInsecureLocalhost: false }, signal)
  const records = await lookup(unbracketHost(url.hostname), { all: true, verbatim: true })
  const addresses = records.map(record => ({ address: record.address, family: record.family }))
  if (addresses.length === 0 || addresses.some(item => classifyIpAddress(item.address) !== 'public')) {
    throw new Error(`refusing to fetch ${url.hostname}: DNS did not resolve exclusively to public addresses`)
  }
  return addresses
}

export function pinnedLookup(addresses: readonly PinnedAddress[]): LookupFunction {
  return (_hostname, options, callback) => {
    if (options.all === true) {
      callback(null, addresses.map(item => ({ address: item.address, family: item.family })))
      return
    }
    const first = addresses[0]
    if (first === undefined) {
      callback(new Error('no pinned address available'), '')
      return
    }
    callback(null, first.address, first.family)
  }
}

export function requestPinned(
  url: URL,
  addresses: readonly PinnedAddress[],
  signal: AbortSignal,
  maximum: number,
  transport: typeof httpRequest = url.protocol === 'https:' ? httpsRequest : httpRequest,
): Promise<PinnedResponse> {
  return new Promise((resolve, reject) => {
    const request = transport(url, {
      method: 'GET',
      headers: { accept: 'text/html,application/xhtml+xml,text/plain', 'user-agent': 'agent-search-core/0.2 (+local)' },
      lookup: pinnedLookup(addresses),
      signal,
    }, response => {
      const chunks: Buffer[] = []
      let total = 0
      const declared = Number(response.headers['content-length'] ?? 0)
      if (declared > maximum) {
        response.destroy()
        reject(new Error(`response exceeds ${maximum} bytes`))
        return
      }
      response.on('data', chunk => {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        total += buffer.byteLength
        if (total > maximum) {
          response.destroy()
          reject(new Error(`response exceeds ${maximum} bytes`))
          return
        }
        chunks.push(buffer)
      })
      response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks) }))
      response.on('error', reject)
    })
    request.on('error', reject)
    request.end()
  })
}

function htmlToText(html: string): { title: string; content: string } {
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? ''
  const content = html
    .replace(/<(script|style|noscript|svg|iframe)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/\s+/g, ' ')
    .trim()
  return { title: title.replace(/\s+/g, ' ').trim(), content }
}

export interface FetchDocumentOptions {
  readonly timeoutMs?: number
  readonly maxBytes?: number
  readonly maxChars?: number
  readonly signal?: AbortSignal
}

export interface FetchedDocument {
  readonly url: string
  readonly title: string
  readonly content: string
  readonly contentType: string
  readonly truncated: boolean
}

export async function fetchPublicDocument(url: string, options: FetchDocumentOptions = {}): Promise<FetchedDocument> {
  const timeoutMs = options.timeoutMs ?? 10_000
  const maxBytes = options.maxBytes ?? 2_000_000
  const maxChars = options.maxChars ?? 200_000
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(new Error(`fetch timeout after ${timeoutMs}ms`)), timeoutMs)
  const signal = options.signal === undefined ? controller.signal : AbortSignal.any([options.signal, controller.signal])
  try {
    let current = new URL(url)
    for (let hops = 0; ; hops += 1) {
      const addresses = await resolvePinnedAddresses(current, signal)
      const response = await requestPinned(current, addresses, signal, maxBytes)
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        if (hops >= 5) throw new Error('too many redirects')
        const location = response.headers.location
        if (location === undefined) throw new Error('redirect without Location')
        current = new URL(location, current)
        continue
      }
      if (response.status < 200 || response.status >= 300) throw new Error(`HTTP ${response.status}`)
      const contentType = response.headers['content-type'] ?? ''
      if (!/html|text\/plain/i.test(contentType)) throw new Error(`unsupported content type: ${contentType}`)
      const raw = new TextDecoder().decode(response.body)
      const parsed = /html/i.test(contentType) ? htmlToText(raw) : { title: current.hostname, content: raw.trim() }
      return {
        url: current.toString(),
        title: parsed.title,
        content: parsed.content.slice(0, maxChars),
        contentType,
        truncated: parsed.content.length > maxChars,
      }
    }
  } finally {
    clearTimeout(timer)
  }
}

type UnknownRecord = Record<string, unknown>

async function loadOptional(relativePath: string): Promise<UnknownRecord | undefined> {
  try { return await import(relativePath) as UnknownRecord } catch { return undefined }
}

function asFunction(value: unknown): ((...args: unknown[]) => unknown) | undefined {
  return typeof value === 'function' ? value as (...args: unknown[]) => unknown : undefined
}

export interface CrawlOptions extends FetchDocumentOptions {
  readonly depth?: number
}

export async function crawlUrl(url: string, options: CrawlOptions = {}): Promise<unknown> {
  const module = await loadOptional('../crawler/index.js')
  if (module !== undefined) {
    for (const name of ['crawl', 'crawlUrl', 'crawlOne']) {
      const fn = asFunction(module[name])
      if (fn !== undefined) return await fn(url, options)
    }
    const create = asFunction(module.createCrawler)
    if (create !== undefined) {
      const crawler = await create(options) as UnknownRecord
      const fn = asFunction(crawler.crawl) ?? asFunction(crawler.crawlUrl)
      if (fn !== undefined) return await fn.call(crawler, url, options)
    }
  }
  const document = await fetchPublicDocument(url, options)
  return {
    available: false,
    fallback: 'single-document-fetch',
    documents: [document],
    diagnostics: [{ level: 'warn', code: 'crawler_unavailable', message: 'v0.2 crawler module is not installed; fetched one document without persistence' }],
  }
}

export async function crawlStatus(): Promise<unknown> {
  const module = await loadOptional('../crawler/index.js')
  if (module !== undefined) {
    for (const name of ['getStatus', 'status', 'crawlStatus']) {
      const fn = asFunction(module[name])
      if (fn !== undefined) return await fn()
    }
    const create = asFunction(module.createCrawler)
    if (create !== undefined) {
      const crawler = await create() as UnknownRecord
      const fn = asFunction(crawler.status) ?? asFunction(crawler.getStatus)
      if (fn !== undefined) return await fn.call(crawler)
    }
  }
  return { available: false, state: 'not_implemented', message: 'v0.2 crawler module is not installed' }
}

export interface ResearchOptions {
  readonly limit?: number
  readonly maxRounds?: number
  readonly signal?: AbortSignal
  readonly orchestrator?: SearchOrchestrator
}

export async function research(query: string, options: ResearchOptions = {}): Promise<unknown> {
  const module = await loadOptional('../research/index.js')
  if (module !== undefined) {
    for (const name of ['runResearch', 'research']) {
      const fn = asFunction(module[name])
      if (fn !== undefined) return await fn(query, options)
    }
    const create = asFunction(module.createResearchLoop)
    if (create !== undefined) {
      const loop = await create(options) as UnknownRecord
      const fn = asFunction(loop.run) ?? asFunction(loop.research)
      if (fn !== undefined) return await fn.call(loop, query, options)
    }
  }
  const signal = options.signal ?? new AbortController().signal
  const orchestrator = options.orchestrator ?? createDefaultOrchestrator()
  const result = await orchestrator.search({ text: query, limit: options.limit ?? 8 }, coreContext(signal, 'research-fallback'))
  return {
    ...result,
    strategy: 'single-search-fallback',
    diagnostics: [{ level: 'warn', code: 'research_unavailable', message: 'v0.2 research module is not installed; returned one search pass', provider: 'core' }, ...result.diagnostics],
  }
}

export interface QrelCase {
  readonly query: string
  readonly relevantUrls?: readonly string[]
  readonly expectedSources?: readonly string[]
}

export interface EvalOptions {
  readonly limit?: number
  readonly signal?: AbortSignal
  readonly orchestrator?: SearchOrchestrator
}

export async function evaluateQrels(input: unknown, options: EvalOptions = {}): Promise<unknown> {
  const cases = (Array.isArray(input) ? input : (input as { cases?: unknown })?.cases) as unknown
  if (!Array.isArray(cases)) throw new Error('qrels must be an array or an object with cases[]')
  const orchestrator = options.orchestrator ?? createDefaultOrchestrator()
  const limit = options.limit ?? 8
  const signal = options.signal ?? new AbortController().signal
  const rows: Array<Record<string, unknown>> = []
  for (const [index, raw] of cases.entries()) {
    const item = raw as QrelCase
    const query = item.query
    if (typeof query !== 'string' || query.trim() === '') continue
    const expected = (item.relevantUrls ?? item.expectedSources ?? []).map(value => canonicalUrl(value)).filter((value): value is string => value !== undefined)
    const searchQuery: SearchQuery = { text: query, limit }
    const response = await orchestrator.search(searchQuery, coreContext(signal, `eval-${index}`))
    const urls = response.items.map(item => canonicalUrl(item.url ?? '')).filter((value): value is string => value !== undefined)
    const hits = expected.filter(value => urls.includes(value))
    const firstRank = hits.length === 0 ? 0 : Math.min(...hits.map(value => urls.indexOf(value) + 1))
    rows.push({
      query,
      expected,
      returnedUrls: urls,
      hits,
      recall: expected.length === 0 ? 1 : hits.length / expected.length,
      precision: urls.length === 0 ? 0 : hits.length / urls.length,
      reciprocalRank: firstRank === 0 ? 0 : 1 / firstRank,
      diagnostics: response.diagnostics,
    })
  }
  const mean = (key: string): number => rows.length === 0 ? 0 : rows.reduce((sum, row) => sum + Number(row[key] ?? 0), 0) / rows.length
  return {
    cases: rows.length,
    limit,
    metrics: { recallAtK: mean('recall'), precisionAtK: mean('precision'), mrr: mean('reciprocalRank') },
    rows,
  }
}
