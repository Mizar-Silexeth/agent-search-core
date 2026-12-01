import type { ProviderDiagnostic } from '../types.js'
import { normalizeScores, reciprocalRankFusion } from './fusion.js'
import type {
  HybridRetrieverOptions,
  LexicalBackend,
  RetrievalDocument,
  RetrievalResult,
  RetrievalSearchOptions,
  Reranker,
  ScoredDocument,
  SemanticBackend,
} from './types.js'
import { RetrievalError } from './types.js'

interface SourceOutcome<T extends RetrievalDocument> {
  readonly name: 'lexical' | 'semantic'
  readonly id: string
  readonly hits: ScoredDocument<T>[]
  readonly diagnostics: ProviderDiagnostic[]
}

function assertIntegerOption(name: string, value: number, minimum: number, maximum: number): void {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${name} must be an integer between ${minimum} and ${maximum}`)
  }
}

function assertWeight(name: string, value: number): void {
  if (!Number.isFinite(value) || value < 0) throw new Error(`${name} must be finite and non-negative`)
}

function diagnostic(
  level: ProviderDiagnostic['level'],
  code: string,
  message: string,
  metadata?: Readonly<Record<string, unknown>>,
  retryable?: boolean,
): ProviderDiagnostic {
  return {
    level,
    code,
    message,
    provider: 'retrieval',
    ...(metadata === undefined ? {} : { metadata }),
    ...(retryable === undefined ? {} : { retryable }),
  }
}

function raceWithHardDeadline<T>(
  operation: Promise<T>,
  timeoutMs: number,
  callerSignal: AbortSignal,
  timeoutError: () => RetrievalError,
  onTimeout: () => void,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (complete: () => void): void => {
      if (settled) return
      settled = true
      if (timer !== undefined) clearTimeout(timer)
      callerSignal.removeEventListener('abort', onAbort)
      complete()
    }
    const onAbort = (): void => finish(() => reject(callerSignal.reason))
    timer = setTimeout(() => {
      if (settled) return
      onTimeout()
      finish(() => reject(timeoutError()))
    }, timeoutMs)
    if (callerSignal.aborted) onAbort()
    else callerSignal.addEventListener('abort', onAbort, { once: true })
    operation.then(
      value => finish(() => resolve(value)),
      error => finish(() => reject(error)),
    )
  })
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isRetrievalDocument(value: unknown): value is RetrievalDocument {
  return isRecord(value)
    && typeof value.id === 'string'
    && value.id.length > 0
    && typeof value.title === 'string'
    && typeof value.content === 'string'
}

function validHits<T extends RetrievalDocument>(value: unknown, limit: number): ScoredDocument<T>[] {
  if (!Array.isArray(value)) throw new RetrievalError('invalid_response', 'retrieval backend did not return an array')
  const hits: ScoredDocument<T>[] = []
  for (const item of value) {
    if (!isRecord(item) || !isRetrievalDocument(item.document) || typeof item.score !== 'number' || !Number.isFinite(item.score)) {
      throw new RetrievalError('invalid_response', 'retrieval backend returned a malformed hit')
    }
    hits.push(item as unknown as ScoredDocument<T>)
    if (hits.length >= limit) break
  }
  return hits
}

export class HybridRetriever<T extends RetrievalDocument> {
  readonly #lexical: LexicalBackend<T> | undefined
  readonly #semantic: SemanticBackend<T> | undefined
  readonly #reranker: Reranker<T> | undefined
  readonly #lexicalEnabled: boolean
  readonly #semanticEnabled: boolean
  readonly #rerankEnabled: boolean
  readonly #limit: number
  readonly #candidatesPerSource: number
  readonly #rerankCandidates: number
  readonly #rrfK: number
  readonly #lexicalWeight: number
  readonly #semanticWeight: number
  readonly #sourceTimeoutMs: number

  constructor(options: HybridRetrieverOptions<T>) {
    this.#lexical = options.lexical
    this.#semantic = options.semantic
    this.#reranker = options.reranker
    this.#lexicalEnabled = options.enableLexical ?? options.lexical !== undefined
    this.#semanticEnabled = options.enableSemantic ?? options.semantic !== undefined
    this.#rerankEnabled = options.enableRerank ?? options.reranker !== undefined
    if (this.#lexicalEnabled && this.#lexical === undefined) throw new Error('lexical retrieval is enabled but no lexical backend was supplied')
    if (this.#semanticEnabled && this.#semantic === undefined) throw new Error('semantic retrieval is enabled but no semantic backend was supplied')
    if (this.#rerankEnabled && this.#reranker === undefined) throw new Error('rerank is enabled but no reranker was supplied')
    if (!this.#lexicalEnabled && !this.#semanticEnabled) throw new Error('at least one retrieval source must be enabled')

    this.#limit = options.limit ?? 10
    this.#candidatesPerSource = options.candidatesPerSource ?? 50
    this.#rerankCandidates = options.rerankCandidates ?? 50
    this.#rrfK = options.rrfK ?? 60
    this.#lexicalWeight = options.lexicalWeight ?? 1
    this.#semanticWeight = options.semanticWeight ?? 1
    this.#sourceTimeoutMs = options.sourceTimeoutMs ?? 15_000
    assertIntegerOption('limit', this.#limit, 1, 1_000)
    assertIntegerOption('candidatesPerSource', this.#candidatesPerSource, 1, 10_000)
    assertIntegerOption('rerankCandidates', this.#rerankCandidates, 1, 10_000)
    assertIntegerOption('rrfK', this.#rrfK, 0, 10_000)
    assertIntegerOption('sourceTimeoutMs', this.#sourceTimeoutMs, 1, 300_000)
    assertWeight('lexicalWeight', this.#lexicalWeight)
    assertWeight('semanticWeight', this.#semanticWeight)
    if (this.#lexicalEnabled && this.#lexicalWeight === 0) {
      throw new Error('lexicalWeight must be greater than zero when lexical retrieval is enabled')
    }
    if (this.#semanticEnabled && this.#semanticWeight === 0) {
      throw new Error('semanticWeight must be greater than zero when semantic retrieval is enabled')
    }
    if (this.#lexicalEnabled && this.#semanticEnabled && this.#lexicalWeight + this.#semanticWeight <= 0) {
      throw new Error('enabled retrieval weights must have a positive sum')
    }
  }

  async #runSource(
    name: 'lexical' | 'semantic',
    backend: LexicalBackend<T> | SemanticBackend<T>,
    query: string,
    callerSignal: AbortSignal,
  ): Promise<SourceOutcome<T>> {
    const controller = new AbortController()
    let timedOut = false
    const signal = AbortSignal.any([callerSignal, controller.signal])
    try {
      const operation = backend.search(query, this.#candidatesPerSource, signal)
      const raw = await raceWithHardDeadline(
        operation,
        this.#sourceTimeoutMs,
        callerSignal,
        () => new RetrievalError('timeout', `${name} retrieval timeout after ${this.#sourceTimeoutMs}ms`, true),
        () => {
          timedOut = true
          controller.abort(new Error(`${name} retrieval timeout after ${this.#sourceTimeoutMs}ms`))
        },
      )
      const hits = validHits<T>(raw, this.#candidatesPerSource)
      return {
        name,
        id: backend.id,
        hits,
        diagnostics: hits.length === 0
          ? [diagnostic('info', `retrieval_${name}_empty`, `${name} retrieval returned no matches`)]
          : [],
      }
    } catch (error) {
      if (callerSignal.aborted) throw callerSignal.reason
      const retryable = error instanceof RetrievalError ? error.retryable : false
      const code = timedOut ? `retrieval_${name}_timeout` : `retrieval_${name}_failed`
      const message = timedOut
        ? `${name} retrieval timeout after ${this.#sourceTimeoutMs}ms`
        : error instanceof Error ? error.message : String(error)
      return {
        name,
        id: backend.id,
        hits: [],
        diagnostics: [diagnostic(timedOut ? 'warn' : 'error', code, message, {
          ...(error instanceof RetrievalError && error.metadata !== undefined ? error.metadata : {}),
        }, timedOut || retryable)],
      }
    }
  }

  async #runRerank(
    query: string,
    items: readonly ScoredDocument<T>[],
    callerSignal: AbortSignal,
  ): Promise<ScoredDocument<T>[]> {
    const reranker = this.#reranker
    if (reranker === undefined) return [...items]
    const controller = new AbortController()
    let timedOut = false
    const signal = AbortSignal.any([callerSignal, controller.signal])
    try {
      const operation = reranker.rerank(query, items, signal)
      const raw = await raceWithHardDeadline(
        operation,
        this.#sourceTimeoutMs,
        callerSignal,
        () => new RetrievalError('timeout', `rerank timeout after ${this.#sourceTimeoutMs}ms`, true),
        () => {
          timedOut = true
          controller.abort(new Error(`rerank timeout after ${this.#sourceTimeoutMs}ms`))
        },
      )
      if (!Array.isArray(raw)) throw new RetrievalError('invalid_response', 'reranker did not return an array')
      return raw.filter(item => item !== null && typeof item === 'object' && Number.isFinite(item.score))
    } catch (error) {
      if (callerSignal.aborted) throw callerSignal.reason
      if (error instanceof RetrievalError) throw error
      if (timedOut) throw new RetrievalError('timeout', `rerank timeout after ${this.#sourceTimeoutMs}ms`, true)
      throw new RetrievalError('failed', error instanceof Error ? error.message : String(error), false)
    }
  }

  async search(query: string, options: RetrievalSearchOptions = {}): Promise<RetrievalResult<T>> {
    const started = Date.now()
    const callerSignal = options.signal ?? new AbortController().signal
    if (callerSignal.aborted) throw callerSignal.reason
    if (query.trim().length === 0) throw new Error('retrieval query must be non-empty')

    const tasks: Array<Promise<SourceOutcome<T>>> = []
    if (this.#lexicalEnabled && this.#lexical !== undefined) {
      tasks.push(this.#runSource('lexical', this.#lexical, query, callerSignal))
    }
    if (this.#semanticEnabled && this.#semantic !== undefined) {
      tasks.push(this.#runSource('semantic', this.#semantic, query, callerSignal))
    }
    const outcomes = await Promise.all(tasks)
    const diagnostics: ProviderDiagnostic[] = outcomes.flatMap(outcome => outcome.diagnostics)
    const lists = outcomes.map(outcome => normalizeScores<T>(outcome.hits))
    const weights = outcomes.map(outcome => outcome.name === 'lexical' ? this.#lexicalWeight : this.#semanticWeight)
    const sourceNames = outcomes.map(outcome => outcome.id)
    const fused = reciprocalRankFusion<T>(lists, { k: this.#rrfK, weights, sourceNames })
    const lexicalCount = outcomes.find(outcome => outcome.name === 'lexical')?.hits.length ?? 0
    const semanticCount = outcomes.find(outcome => outcome.name === 'semantic')?.hits.length ?? 0
    const candidates = lexicalCount + semanticCount

    let items = fused.slice(0, this.#limit)
    let reranked = false
    if (this.#rerankEnabled && fused.length > 0) {
      const rerankInput = fused.slice(0, this.#rerankCandidates)
      const candidateById = new Map(rerankInput.map(item => [item.document.id, item]))
      try {
        const rerankedHits = await this.#runRerank(query, rerankInput, callerSignal)
        const seen = new Set<string>()
        const accepted: ScoredDocument<T>[] = []
        for (const hit of rerankedHits) {
          const candidate = candidateById.get(hit.document.id)
          if (candidate === undefined || seen.has(hit.document.id)) continue
          seen.add(hit.document.id)
          accepted.push({
            document: candidate.document,
            score: hit.score,
            ...(candidate.sources === undefined ? {} : { sources: candidate.sources }),
          })
        }
        if (accepted.length === 0) throw new RetrievalError('invalid_response', 'reranker returned no candidate documents')
        accepted.sort((left, right) => {
          if (left.score !== right.score) return right.score - left.score
          return left.document.id.localeCompare(right.document.id)
        })
        items = accepted.slice(0, this.#limit)
        reranked = true
      } catch (error) {
        if (callerSignal.aborted) throw callerSignal.reason
        const retryable = error instanceof RetrievalError ? error.retryable : false
        diagnostics.push(diagnostic('warn', 'retrieval_rerank_failed', error instanceof Error ? error.message : String(error), {
          ...(error instanceof RetrievalError && error.metadata !== undefined ? error.metadata : {}),
        }, retryable))
      }
    }

    return {
      items,
      diagnostics,
      stats: {
        candidates,
        returned: items.length,
        durationMs: Date.now() - started,
        lexicalCount,
        semanticCount,
        reranked,
      },
      ablation: {
        lexical: this.#lexicalEnabled,
        semantic: this.#semanticEnabled,
        rerank: this.#rerankEnabled,
      },
    }
  }
}
