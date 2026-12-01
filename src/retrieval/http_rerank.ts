import type { FetchLike, RetrievalDocument, Reranker, ScoredDocument } from './types.js'
import { RetrievalError } from './types.js'

export interface HttpCrossEncoderRerankerOptions<T extends RetrievalDocument> {
  readonly url: string
  readonly model?: string
  readonly headers?: Readonly<Record<string, string>>
  readonly timeoutMs?: number
  readonly maxResponseBytes?: number
  readonly fetchImpl?: FetchLike
  readonly text?: (document: T) => string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function assertIntegerOption(name: string, value: number, minimum: number, maximum: number): void {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${name} must be an integer between ${minimum} and ${maximum}`)
  }
}

async function readBoundedJson(response: Response, maximum: number): Promise<unknown> {
  if (response.body === null) {
    const text = await response.text()
    if (new TextEncoder().encode(text).byteLength > maximum) {
      throw new RetrievalError('response_too_large', 'rerank response exceeded the byte limit', true, { limit: maximum })
    }
    try {
      return JSON.parse(text) as unknown
    } catch {
      throw new RetrievalError('bad_json', 'rerank endpoint returned invalid JSON')
    }
  }

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let total = 0
  let text = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maximum) {
      await reader.cancel().catch(() => undefined)
      throw new RetrievalError('response_too_large', 'rerank response exceeded the byte limit', true, { limit: maximum })
    }
    text += decoder.decode(value, { stream: true })
  }
  text += decoder.decode()
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new RetrievalError('bad_json', 'rerank endpoint returned invalid JSON')
  }
}

function resultRows(root: unknown): unknown[] {
  if (Array.isArray(root)) return root
  if (isRecord(root) && Array.isArray(root.results)) return root.results
  if (isRecord(root) && Array.isArray(root.data)) return root.data
  throw new RetrievalError('invalid_response', 'rerank response has no results array')
}

/** Adapter for the common local `/rerank` contract used by TEI-compatible servers. */
export class HttpCrossEncoderReranker<T extends RetrievalDocument> implements Reranker<T> {
  readonly id = 'cross-encoder-http'
  readonly #url: string
  readonly #model: string | undefined
  readonly #headers: Readonly<Record<string, string>>
  readonly #timeoutMs: number
  readonly #maxResponseBytes: number
  readonly #fetchImpl: FetchLike
  readonly #text: (document: T) => string

  constructor(options: HttpCrossEncoderRerankerOptions<T>) {
    if (typeof options.url !== 'string' || options.url.length === 0) throw new Error('rerank url must be non-empty')
    this.#url = options.url
    this.#model = options.model
    this.#headers = { ...(options.headers ?? {}) }
    this.#timeoutMs = options.timeoutMs ?? 15_000
    this.#maxResponseBytes = options.maxResponseBytes ?? 1_048_576
    assertIntegerOption('timeoutMs', this.#timeoutMs, 1, 300_000)
    assertIntegerOption('maxResponseBytes', this.#maxResponseBytes, 1_024, 16_777_216)
    this.#fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis)
    this.#text = options.text ?? (document => document.content)
  }

  async rerank(
    query: string,
    items: readonly ScoredDocument<T>[],
    signal: AbortSignal,
  ): Promise<ScoredDocument<T>[]> {
    if (signal.aborted) throw signal.reason
    if (items.length === 0) return []
    if (query.trim().length === 0) throw new RetrievalError('empty_query', 'rerank query must be non-empty')

    const controller = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort(new Error(`rerank timeout after ${this.#timeoutMs}ms`))
    }, this.#timeoutMs)
    const requestSignal = AbortSignal.any([signal, controller.signal])

    try {
      const response = await this.#fetchImpl(this.#url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...this.#headers },
        body: JSON.stringify({
          ...(this.#model === undefined ? {} : { model: this.#model }),
          query,
          documents: items.map(item => this.#text(item.document)),
          top_n: items.length,
        }),
        signal: requestSignal,
      })
      if (!response.ok) {
        throw new RetrievalError('http_error', `rerank endpoint returned HTTP ${response.status}`, response.status >= 500, {
          status: response.status,
        })
      }
      const root = await readBoundedJson(response, this.#maxResponseBytes)
      const byIndex = new Map<number, ScoredDocument<T>>()
      for (const row of resultRows(root)) {
        if (!isRecord(row)) continue
        const index = row.index
        const rawScore = row.relevance_score ?? row.score
        if (!Number.isInteger(index) || typeof index !== 'number' || index < 0 || index >= items.length) continue
        if (typeof rawScore !== 'number' || !Number.isFinite(rawScore)) continue
        const item = items[index]
        if (item === undefined) continue
        const existing = byIndex.get(index)
        if (existing === undefined || rawScore > existing.score) byIndex.set(index, { document: item.document, score: rawScore })
      }
      if (byIndex.size === 0) throw new RetrievalError('invalid_response', 'rerank response contained no usable scores')
      return [...byIndex.values()].sort((left, right) => {
        if (left.score !== right.score) return right.score - left.score
        return left.document.id.localeCompare(right.document.id)
      })
    } catch (error) {
      if (signal.aborted) throw signal.reason
      if (error instanceof RetrievalError) throw error
      if (timedOut) throw new RetrievalError('timeout', `rerank timeout after ${this.#timeoutMs}ms`, true)
      throw new RetrievalError('unavailable', error instanceof Error ? error.message : String(error), true)
    } finally {
      clearTimeout(timer)
    }
  }
}
