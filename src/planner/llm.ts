import type { ProviderDiagnostic, SearchFilters, SearchKind } from '../types.js'
import { DeterministicQueryPlanner, cleanQueryText } from './deterministic.js'
import type { PlanOptions, PlannerInput, QueryPlan, QueryPlanner } from './types.js'
import { isSearchKind } from './types.js'

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>

export interface OpenAICompatiblePlannerOptions {
  readonly url: string
  readonly model: string
  readonly apiKey?: string
  readonly headers?: Readonly<Record<string, string>>
  readonly timeoutMs?: number
  readonly maxResponseBytes?: number
  readonly maxQueries?: number
  readonly fetchImpl?: FetchLike
}

class PlannerLlmError extends Error {
  readonly code: string
  readonly retryable: boolean
  readonly metadata?: Readonly<Record<string, unknown>>

  constructor(code: string, message: string, retryable = false, metadata?: Readonly<Record<string, unknown>>) {
    super(message)
    this.name = 'PlannerLlmError'
    this.code = code
    this.retryable = retryable
    if (metadata !== undefined) this.metadata = metadata
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true
}

function assertIntegerOption(name: string, value: number, minimum: number, maximum: number): void {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${name} must be an integer between ${minimum} and ${maximum}`)
  }
}

function chatCompletionsUrl(value: string): string {
  if (value.endsWith('/chat/completions')) return value
  return `${value.replace(/\/+$/, '')}/chat/completions`
}

async function readBoundedJson(response: Response, maximum: number): Promise<unknown> {
  if (response.body === null) {
    const text = await response.text()
    if (new TextEncoder().encode(text).byteLength > maximum) {
      throw new PlannerLlmError('response_too_large', 'planner response exceeded the byte limit', true, { limit: maximum })
    }
    try {
      return JSON.parse(text) as unknown
    } catch {
      throw new PlannerLlmError('bad_json', 'planner endpoint returned invalid JSON')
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
      throw new PlannerLlmError('response_too_large', 'planner response exceeded the byte limit', true, { limit: maximum })
    }
    text += decoder.decode(value, { stream: true })
  }
  text += decoder.decode()
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new PlannerLlmError('bad_json', 'planner endpoint returned invalid JSON')
  }
}

function stringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value) || !value.every(item => typeof item === 'string')) return undefined
  return value
}

function validKinds(value: unknown): { kinds: SearchKind[]; ignored: number } {
  if (!Array.isArray(value)) return { kinds: [], ignored: 0 }
  const kinds: SearchKind[] = []
  let ignored = 0
  for (const item of value) {
    if (isSearchKind(item)) kinds.push(item)
    else ignored += 1
  }
  return { kinds: [...new Set(kinds)], ignored }
}

function nonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

function sanitizeFilters(value: unknown): SearchFilters {
  if (!isRecord(value)) return {}
  const domains = stringArray(value.domains)
  const excludeDomains = stringArray(value.excludeDomains)
  const languages = stringArray(value.languages)
  return {
    ...(domains !== undefined && domains.length > 0 ? { domains: domains.map(item => item.trim().toLocaleLowerCase()).filter(Boolean) } : {}),
    ...(excludeDomains !== undefined && excludeDomains.length > 0 ? { excludeDomains: excludeDomains.map(item => item.trim().toLocaleLowerCase()).filter(Boolean) } : {}),
    ...(languages !== undefined && languages.length > 0 ? { languages: languages.map(item => item.trim()).filter(Boolean) } : {}),
    ...(typeof value.since === 'string' && value.since.length > 0 ? { since: value.since } : {}),
    ...(typeof value.until === 'string' && value.until.length > 0 ? { until: value.until } : {}),
    ...(nonNegativeInteger(value.maxAgeDays) ? { maxAgeDays: value.maxAgeDays } : {}),
    ...(typeof value.includeContent === 'boolean' ? { includeContent: value.includeContent } : {}),
    ...(isRecord(value.metadata) ? { metadata: { ...value.metadata } } : {}),
  }
}

function mergeFilters(base: SearchFilters, override: SearchFilters): SearchFilters {
  const union = (left: readonly string[] | undefined, right: readonly string[] | undefined): string[] | undefined => {
    if (left === undefined && right === undefined) return undefined
    return [...new Set([...(left ?? []), ...(right ?? [])])]
  }
  const domains = union(base.domains, override.domains)
  const excludeDomains = union(base.excludeDomains, override.excludeDomains)
  const languages = union(base.languages, override.languages)
  const since = override.since ?? base.since
  const until = override.until ?? base.until
  const maxAgeDays = override.maxAgeDays ?? base.maxAgeDays
  const includeContent = override.includeContent ?? base.includeContent
  return {
    ...(domains !== undefined && domains.length > 0 ? { domains } : {}),
    ...(excludeDomains !== undefined && excludeDomains.length > 0 ? { excludeDomains } : {}),
    ...(languages !== undefined && languages.length > 0 ? { languages } : {}),
    ...(since !== undefined ? { since } : {}),
    ...(until !== undefined ? { until } : {}),
    ...(maxAgeDays !== undefined ? { maxAgeDays } : {}),
    ...(includeContent !== undefined ? { includeContent } : {}),
    ...(override.metadata !== undefined || base.metadata !== undefined
      ? { metadata: { ...(base.metadata ?? {}), ...(override.metadata ?? {}) } }
      : {}),
  }
}

function extractContent(root: unknown): string {
  if (!isRecord(root) || !Array.isArray(root.choices) || root.choices.length === 0) {
    throw new PlannerLlmError('invalid_response', 'planner response has no choices')
  }
  const choice: unknown = root.choices[0]
  if (!isRecord(choice)) throw new PlannerLlmError('invalid_response', 'planner choice is not an object')
  const message = isRecord(choice.message) ? choice.message : undefined
  const content = message?.content ?? choice.text
  if (typeof content !== 'string' || content.trim().length === 0) {
    throw new PlannerLlmError('invalid_response', 'planner response has no text content')
  }
  return content.trim()
}

function parsePlanContent(content: string): unknown {
  const unfenced = content
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim()
  try {
    return JSON.parse(unfenced) as unknown
  } catch {
    throw new PlannerLlmError('bad_json', 'planner returned invalid JSON')
  }
}

function uniqueQueries(values: readonly string[], maximum: number): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of values) {
    const value = cleanQueryText(raw)
    if (value.length === 0) continue
    const key = value.toLocaleLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push(value)
    if (result.length >= maximum) break
  }
  return result
}

function failureDiagnostic(error: PlannerLlmError, durationMs: number): ProviderDiagnostic {
  const level: ProviderDiagnostic['level'] = error.retryable ? 'warn' : 'error'
  return {
    level,
    code: `planner_llm_${error.code}`,
    message: error.message,
    provider: 'planner-llm',
    durationMs,
    retryable: error.retryable,
    ...(error.metadata === undefined ? {} : { metadata: error.metadata }),
  }
}

export class OpenAICompatibleQueryPlanner implements QueryPlanner {
  readonly #url: string
  readonly #model: string
  readonly #apiKey: string | undefined
  readonly #headers: Readonly<Record<string, string>>
  readonly #timeoutMs: number
  readonly #maxResponseBytes: number
  readonly #maxQueries: number
  readonly #fetchImpl: FetchLike
  readonly #deterministic: DeterministicQueryPlanner

  constructor(options: OpenAICompatiblePlannerOptions) {
    if (typeof options.url !== 'string' || options.url.length === 0) throw new Error('planner url must be non-empty')
    if (typeof options.model !== 'string' || options.model.length === 0) throw new Error('planner model must be non-empty')
    this.#url = chatCompletionsUrl(options.url)
    this.#model = options.model
    this.#apiKey = options.apiKey
    this.#headers = { ...(options.headers ?? {}) }
    this.#timeoutMs = options.timeoutMs ?? 15_000
    this.#maxResponseBytes = options.maxResponseBytes ?? 1_048_576
    this.#maxQueries = options.maxQueries ?? 8
    assertIntegerOption('timeoutMs', this.#timeoutMs, 1, 300_000)
    assertIntegerOption('maxResponseBytes', this.#maxResponseBytes, 1_024, 16_777_216)
    assertIntegerOption('maxQueries', this.#maxQueries, 1, 32)
    this.#fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis)
    this.#deterministic = new DeterministicQueryPlanner({ maxQueries: this.#maxQueries })
  }

  async plan(input: PlannerInput, options: PlanOptions = {}): Promise<QueryPlan> {
    const fallback = await this.#deterministic.plan(input)
    if (isAborted(options.signal)) throw options.signal?.reason
    if (fallback.queries.length === 0) {
      return {
        ...fallback,
        diagnostics: [...fallback.diagnostics, {
          level: 'info',
          code: 'planner_llm_skipped',
          message: 'LLM planner skipped because the normalized query is empty',
          provider: 'planner-llm',
        }],
      }
    }

    const started = Date.now()
    const controller = new AbortController()
    let timedOut = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let onCallerAbort: (() => void) | undefined
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        timedOut = true
        controller.abort(new Error(`planner timeout after ${this.#timeoutMs}ms`))
        reject(new PlannerLlmError('timeout', `planner timeout after ${this.#timeoutMs}ms`, true))
      }, this.#timeoutMs)
    })
    const callerAbort = new Promise<never>((_resolve, reject) => {
      if (options.signal === undefined) return
      onCallerAbort = (): void => reject(options.signal?.reason)
      if (options.signal.aborted) onCallerAbort()
      else options.signal.addEventListener('abort', onCallerAbort, { once: true })
    })
    const signal = options.signal === undefined
      ? controller.signal
      : AbortSignal.any([options.signal, controller.signal])

    const prompt = [
      'Plan retrieval queries for a local-first search engine.',
      'Return JSON only with this shape:',
      '{"queries":["query one","query two"],"kinds":["web","docs"],"filters":{}}',
      'Allowed kinds: web, github, npm, arxiv, docs, security, news, site, knowledge.',
      'Keep the original query meaning. Generate at most 6 useful subqueries. Do not invent facts.',
      `Original query: ${fallback.queries[0]}`,
      `Existing kinds: ${fallback.kinds.join(', ')}`,
    ].join('\n')

    try {
      const operation = (async (): Promise<QueryPlan> => {
      const headers: Record<string, string> = {
        'content-type': 'application/json',
        ...this.#headers,
      }
      if (this.#apiKey !== undefined && headers.authorization === undefined && headers.Authorization === undefined) {
        headers.authorization = `Bearer ${this.#apiKey}`
      }
      const response = await this.#fetchImpl(this.#url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: this.#model,
          messages: [{ role: 'user', content: prompt }],
          temperature: 0,
          response_format: { type: 'json_object' },
        }),
        signal,
      })
      if (!response.ok) {
        throw new PlannerLlmError('http_error', `planner endpoint returned HTTP ${response.status}`, response.status >= 500, {
          status: response.status,
        })
      }

      const root = await readBoundedJson(response, this.#maxResponseBytes)
      const parsed = parsePlanContent(extractContent(root))
      if (!isRecord(parsed)) throw new PlannerLlmError('invalid_plan', 'planner JSON must be an object')
      const rawQueries = stringArray(parsed.queries)
      if (rawQueries === undefined) throw new PlannerLlmError('invalid_plan', 'planner queries must be an array of strings')
      const llmQueries = uniqueQueries(rawQueries, this.#maxQueries)
      if (llmQueries.length === 0) throw new PlannerLlmError('invalid_plan', 'planner returned no usable queries')

      const queries = uniqueQueries([fallback.queries[0] ?? '', ...llmQueries], this.#maxQueries)
      const kindResult = validKinds(parsed.kinds)
      const kinds = kindResult.kinds.length > 0 ? kindResult.kinds : fallback.kinds
      const filters = mergeFilters(fallback.filters, sanitizeFilters(parsed.filters))
      const diagnostics = [...fallback.diagnostics]
      if (kindResult.ignored > 0) {
        diagnostics.push({
          level: 'warn',
          code: 'planner_llm_invalid_kinds',
          message: `ignored ${kindResult.ignored} invalid search kind(s)`,
          provider: 'planner-llm',
        })
      }
      diagnostics.push({
        level: 'info',
        code: 'planner_llm',
        message: 'LLM query plan accepted',
        provider: 'planner-llm',
        durationMs: Date.now() - started,
        metadata: { queryCount: queries.length, kinds },
      })
      return { queries, kinds, filters, strategy: 'llm', diagnostics }
      })()
      return await Promise.race([operation, deadline, callerAbort])
    } catch (error) {
      if (isAborted(options.signal)) throw options.signal?.reason
      const normalized = error instanceof PlannerLlmError
        ? error
        : timedOut
          ? new PlannerLlmError('timeout', `planner timeout after ${this.#timeoutMs}ms`, true)
          : new PlannerLlmError('unavailable', error instanceof Error ? error.message : String(error), true)
      return {
        ...fallback,
        diagnostics: [...fallback.diagnostics, failureDiagnostic(normalized, Date.now() - started)],
      }
    } finally {
      if (timer !== undefined) clearTimeout(timer)
      if (options.signal !== undefined && onCallerAbort !== undefined) {
        options.signal.removeEventListener('abort', onCallerAbort)
      }
    }
  }
}
