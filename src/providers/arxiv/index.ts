import { stableId } from '../../util.js'
import type {
  ProviderDiagnostic,
  ProviderResult,
  SearchContext,
  SearchEvidence,
  SearchProvider,
  SearchQuery,
} from '../../types.js'
import { ProviderError } from '../../types.js'
import { parseArxivAtom } from './atom.js'
import type { ArxivEntry } from './atom.js'

export const ARXIV_PROVIDER_ID = 'arxiv'
export const DEFAULT_ARXIV_PROVIDER_ID = ARXIV_PROVIDER_ID
export const DEFAULT_ARXIV_ENDPOINT = 'https://export.arxiv.org/api/query'
export const DEFAULT_ARXIV_REQUEST_INTERVAL_MS = 3_000

const DEFAULT_TIMEOUT_MS = 15_000
const DEFAULT_MAX_RESPONSE_BYTES = 5 * 1024 * 1024
const DEFAULT_MAX_RESULTS = 10
const MAX_RESULTS = 100
const MAX_QUERY_LENGTH = 2_000
const SNIPPET_LENGTH = 1_000

export interface ArxivProviderOptions {
  /** Override primarily for local mock servers. Defaults to the official API. */
  readonly endpoint?: string
  readonly timeoutMs?: number
  /** Minimum start-to-start interval. The conservative default is 3000 ms. */
  readonly requestIntervalMs?: number
  readonly maxResponseBytes?: number
  readonly maxResults?: number
}

export function createArxivProvider(options: ArxivProviderOptions = {}): SearchProvider {
  return new ArxivProvider(options)
}

class ArxivProvider implements SearchProvider {
  readonly id = ARXIV_PROVIDER_ID
  readonly kinds = ['arxiv'] as const

  readonly #endpoint: URL
  readonly #timeoutMs: number
  readonly #requestIntervalMs: number
  readonly #maxResponseBytes: number
  readonly #maxResults: number

  #queue: Promise<void> = Promise.resolve()
  #nextStartAt = 0

  constructor(options: ArxivProviderOptions) {
    this.#endpoint = parseEndpoint(options.endpoint ?? DEFAULT_ARXIV_ENDPOINT)
    this.#timeoutMs = positiveInteger(options.timeoutMs, DEFAULT_TIMEOUT_MS)
    this.#requestIntervalMs = nonNegativeInteger(options.requestIntervalMs, DEFAULT_ARXIV_REQUEST_INTERVAL_MS)
    this.#maxResponseBytes = positiveInteger(options.maxResponseBytes, DEFAULT_MAX_RESPONSE_BYTES)
    this.#maxResults = Math.min(MAX_RESULTS, positiveInteger(options.maxResults, DEFAULT_MAX_RESULTS))
  }

  async search(query: SearchQuery, context: SearchContext): Promise<ProviderResult> {
    const started = Date.now()
    const text = query.text.trim()
    if (text.length === 0) {
      return {
        items: [],
        diagnostics: [diagnostic('error', 'arxiv_invalid_query', 'Search query must not be empty', started)],
      }
    }
    if (text.length > MAX_QUERY_LENGTH) {
      return {
        items: [],
        diagnostics: [diagnostic('error', 'arxiv_invalid_query', `Search query exceeds ${MAX_QUERY_LENGTH} characters`, started)],
      }
    }

    const requestedLimit = queryLimit(query, this.#maxResults)
    const url = buildQueryUrl(this.#endpoint, text, requestedLimit)

    try {
      const xml = await this.#request(url, context.signal)
      const feed = parseArxivAtom(xml)
      const includeContent = query.filters?.includeContent === true
      const items = feed.entries.slice(0, requestedLimit).map((entry, index) => toEvidence(entry, index, includeContent))
      const diagnostics: ProviderDiagnostic[] = []

      if (feed.skippedEntries > 0) {
        diagnostics.push(diagnostic(
          'warn',
          'arxiv_incomplete_entries',
          `Skipped ${feed.skippedEntries} malformed Atom entr${feed.skippedEntries === 1 ? 'y' : 'ies'}`,
          started,
          { skippedEntries: feed.skippedEntries },
        ))
      }

      if (items.length === 0) {
        diagnostics.push(diagnostic('info', 'arxiv_empty', 'arXiv returned no matching papers', started, {
          ...(feed.totalResults === undefined ? {} : { totalResults: feed.totalResults }),
        }))
      } else {
        diagnostics.push(diagnostic('info', 'arxiv_search_ok', `Returned ${items.length} arXiv paper${items.length === 1 ? '' : 's'}`, started, {
          ...(feed.totalResults === undefined ? {} : { totalResults: feed.totalResults }),
        }))
      }

      return { items, diagnostics }
    } catch (error) {
      return { items: [], diagnostics: [diagnosticFromError(error, started)] }
    }
  }

  async #request(url: URL, signal: AbortSignal): Promise<string> {
    return this.#schedule(signal, async () => {
      throwIfAborted(signal)
      const controller = new AbortController()
      let timedOut = false
      const timeout = setTimeout(() => {
        timedOut = true
        controller.abort()
      }, this.#timeoutMs)
      const onAbort = (): void => controller.abort()
      signal.addEventListener('abort', onAbort, { once: true })

      try {
        const response = await fetch(url, {
          signal: controller.signal,
          headers: {
            accept: 'application/atom+xml',
            'user-agent': 'agent-search-core/0.0 (+local-first arXiv provider)',
          },
        })

        if (!response.ok) {
          await response.body?.cancel().catch(() => undefined)
          throw new ProviderError(
            ARXIV_PROVIDER_ID,
            'arxiv_http_error',
            `arXiv API returned HTTP ${response.status}`,
            response.status === 429 || response.status >= 500,
          )
        }

        return await readLimitedBody(response, this.#maxResponseBytes)
      } catch (error) {
        if (timedOut) {
          throw new ProviderError(ARXIV_PROVIDER_ID, 'arxiv_timeout', `arXiv request timed out after ${this.#timeoutMs} ms`, true)
        }
        if (signal.aborted) throw abortedError()
        if (error instanceof ProviderError) throw error
        if (error instanceof Error && error.name === 'AbortError') throw abortedError()
        const message = error instanceof Error ? error.message : String(error)
        throw new ProviderError(ARXIV_PROVIDER_ID, 'arxiv_network_error', `arXiv request failed: ${message}`, true)
      } finally {
        clearTimeout(timeout)
        signal.removeEventListener('abort', onAbort)
      }
    })
  }

  async #schedule<T>(signal: AbortSignal, task: () => Promise<T>): Promise<T> {
    throwIfAborted(signal)
    const previous = this.#queue
    let release: (() => void) | undefined
    const current = new Promise<void>(resolve => {
      release = resolve
    })
    // The tail must include both the prior task and this waiter. Otherwise an
    // aborted waiter could release the chain early and let a later request
    // overlap the request that is still running.
    this.#queue = previous.then(() => current, () => current)

    try {
      await raceWithAbort(previous, signal)
      const delay = Math.max(0, this.#nextStartAt - Date.now())
      if (delay > 0) await sleep(delay, signal)
      throwIfAborted(signal)
      this.#nextStartAt = Date.now() + this.#requestIntervalMs
      return await task()
    } finally {
      release?.()
    }
  }
}

function buildQueryUrl(endpoint: URL, text: string, limit: number): URL {
  const url = new URL(endpoint)
  url.searchParams.set('search_query', `all:"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`)
  url.searchParams.set('start', '0')
  url.searchParams.set('max_results', String(limit))
  url.searchParams.set('sortBy', 'relevance')
  url.searchParams.set('sortOrder', 'descending')
  return url
}

function queryLimit(query: Readonly<{ limit?: number }>, fallback: number): number {
  if (query.limit === undefined || !Number.isFinite(query.limit)) return fallback
  return Math.min(MAX_RESULTS, Math.max(1, Math.floor(query.limit)))
}

function toEvidence(entry: ArxivEntry, index: number, includeContent: boolean): SearchEvidence {
  const snippet = truncate(entry.abstract, SNIPPET_LENGTH)
  const content = includeContent && entry.abstract.length > 0 ? entry.abstract : undefined
  return {
    id: stableId(ARXIV_PROVIDER_ID, entry.arxivId),
    provider: ARXIV_PROVIDER_ID,
    kind: 'arxiv',
    title: entry.title,
    url: entry.absUrl,
    snippet,
    ...(content === undefined ? {} : { content }),
    ...(entry.publishedAt === undefined ? {} : { publishedAt: entry.publishedAt }),
    ...(entry.authors.length === 0 ? {} : { author: entry.authors.join(', ') }),
    score: 1 / (index + 1),
    citations: content === undefined ? [] : [{ quote: entry.abstract, locator: 'abstract' }],
    metadata: {
      arxivId: entry.arxivId,
      absUrl: entry.absUrl,
      pdfUrl: entry.pdfUrl,
      authors: entry.authors,
      categories: entry.categories,
      ...(entry.updatedAt === undefined ? {} : { updatedAt: entry.updatedAt }),
      ...(entry.primaryCategory === undefined ? {} : { primaryCategory: entry.primaryCategory }),
      ...(entry.doi === undefined ? {} : { doi: entry.doi }),
      ...(entry.journalRef === undefined ? {} : { journalRef: entry.journalRef }),
      ...(entry.comment === undefined ? {} : { comment: entry.comment }),
    },
  }
}

async function readLimitedBody(response: Response, maxBytes: number): Promise<string> {
  const contentLength = Number(response.headers.get('content-length'))
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    await response.body?.cancel().catch(() => undefined)
    throw new ProviderError(ARXIV_PROVIDER_ID, 'arxiv_response_too_large', `arXiv response exceeds ${maxBytes} bytes`)
  }
  if (response.body === null) return ''

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined)
        throw new ProviderError(ARXIV_PROVIDER_ID, 'arxiv_response_too_large', `arXiv response exceeds ${maxBytes} bytes`)
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }

  const merged = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder('utf-8').decode(merged)
}

function diagnostic(
  level: ProviderDiagnostic['level'],
  code: string,
  message: string,
  started: number,
  metadata?: Readonly<Record<string, unknown>>,
): ProviderDiagnostic {
  return {
    level,
    code,
    message,
    provider: ARXIV_PROVIDER_ID,
    durationMs: Date.now() - started,
    ...(metadata === undefined ? {} : { metadata }),
  }
}

function diagnosticFromError(error: unknown, started: number): ProviderDiagnostic {
  if (error instanceof ProviderError) {
    return diagnostic(
      error.code === 'arxiv_aborted' ? 'warn' : 'error',
      error.code,
      error.message,
      started,
      { retryable: error.retryable },
    )
  }
  const message = error instanceof Error ? error.message : String(error)
  return diagnostic('error', 'arxiv_parse_error', message, started)
}

function parseEndpoint(value: string): URL {
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new Error('arXiv endpoint must be an absolute HTTP(S) URL')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('arXiv endpoint must use HTTP or HTTPS')
  }
  if (url.username.length > 0 || url.password.length > 0) {
    throw new Error('arXiv endpoint must not contain credentials')
  }
  return url
}

function positiveInteger(value: number | undefined, fallback: number): number {
  return value === undefined || !Number.isFinite(value) || value <= 0 ? fallback : Math.floor(value)
}

function nonNegativeInteger(value: number | undefined, fallback: number): number {
  return value === undefined || !Number.isFinite(value) || value < 0 ? fallback : Math.floor(value)
}

function truncate(value: string, maxLength: number): string {
  return value.length <= maxLength ? value : `${value.slice(0, maxLength - 1)}…`
}

function abortedError(): ProviderError {
  return new ProviderError(ARXIV_PROVIDER_ID, 'arxiv_aborted', 'arXiv request was aborted')
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortedError()
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(abortedError())
      return
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
      reject(abortedError())
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

function raceWithAbort(previous: Promise<void>, signal: AbortSignal): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(abortedError())
      return
    }
    const onAbort = (): void => {
      signal.removeEventListener('abort', onAbort)
      reject(abortedError())
    }
    signal.addEventListener('abort', onAbort, { once: true })
    previous.then(
      () => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      },
      error => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}

export { canonicalArxivId, parseArxivAtom } from './atom.js'
export type { ArxivEntry, ArxivFeed } from './atom.js'
