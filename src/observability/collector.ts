import { citationCounts } from './citations.js'
import type { ObservabilityOptions, ObservabilitySample, ObservabilitySnapshot } from './types.js'

interface StoredSample {
  readonly timestamp: number
  readonly durationMs: number
  readonly citationTotal: number
  readonly citationValid: number
  readonly evidenceTotal: number
  readonly evidenceWithCitation: number
  readonly providerCalls: number
  readonly providerFailures: number
  readonly providerTimeouts: number
  readonly zeroResult: boolean | undefined
  readonly answerSuccess: boolean | undefined
}

function assertNonNegativeInteger(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 0) throw new RangeError(`${name} must be a non-negative integer`)
}

function assertFiniteNonNegative(name: string, value: number): void {
  if (!Number.isFinite(value) || value < 0) throw new RangeError(`${name} must be a finite non-negative number`)
}

function percentile(values: readonly number[], fraction: number): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((left, right) => left - right)
  const index = Math.max(0, Math.min(sorted.length - 1, Math.round((sorted.length - 1) * fraction)))
  return sorted[index] ?? null
}

function rate(numerator: number, denominator: number): number | null {
  return denominator === 0 ? null : numerator / denominator
}

/** In-memory, bounded, zero-dependency observability collector. */
export class ObservabilityCollector {
  readonly #clock: () => number
  readonly #windowMs: number | undefined
  readonly #maxSamples: number
  readonly #samples: StoredSample[] = []

  constructor(options: ObservabilityOptions = {}) {
    this.#clock = options.clock ?? Date.now
    this.#windowMs = options.windowMs
    this.#maxSamples = options.maxSamples ?? 10_000
    if (this.#windowMs !== undefined && (!Number.isInteger(this.#windowMs) || this.#windowMs <= 0)) {
      throw new RangeError('windowMs must be a positive integer')
    }
    if (!Number.isInteger(this.#maxSamples) || this.#maxSamples <= 0) {
      throw new RangeError('maxSamples must be a positive integer')
    }
  }

  record(sample: ObservabilitySample): void {
    assertFiniteNonNegative('durationMs', sample.durationMs)
    const providerCalls = sample.providerCalls ?? 0
    const providerFailures = sample.providerFailures ?? 0
    const providerTimeouts = sample.providerTimeouts ?? 0
    assertNonNegativeInteger('providerCalls', providerCalls)
    assertNonNegativeInteger('providerFailures', providerFailures)
    assertNonNegativeInteger('providerTimeouts', providerTimeouts)
    if (providerFailures > providerCalls) throw new RangeError('providerFailures cannot exceed providerCalls')
    if (providerTimeouts > providerCalls) throw new RangeError('providerTimeouts cannot exceed providerCalls')

    const timestamp = this.#clock()
    if (!Number.isFinite(timestamp)) throw new RangeError('clock must return a finite timestamp')
    const citations = citationCounts(sample.items ?? [])
    const zeroResult = sample.zeroResult ?? (sample.items === undefined ? undefined : sample.items.length === 0)
    this.#samples.push({
      timestamp,
      durationMs: sample.durationMs,
      citationTotal: citations.total,
      citationValid: citations.valid,
      evidenceTotal: citations.evidenceTotal,
      evidenceWithCitation: citations.evidenceWithCitation,
      providerCalls,
      providerFailures,
      providerTimeouts,
      zeroResult,
      answerSuccess: sample.answerSuccess,
    })
    if (this.#samples.length > this.#maxSamples) this.#samples.splice(0, this.#samples.length - this.#maxSamples)
  }

  snapshot(): ObservabilitySnapshot {
    const now = this.#clock()
    if (!Number.isFinite(now)) throw new RangeError('clock must return a finite timestamp')
    const samples = this.#windowMs === undefined
      ? [...this.#samples]
      : this.#samples.filter(sample => sample.timestamp >= now - (this.#windowMs ?? 0))

    const durations = samples.map(sample => sample.durationMs)
    const citationTotal = samples.reduce((sum, sample) => sum + sample.citationTotal, 0)
    const citationValid = samples.reduce((sum, sample) => sum + sample.citationValid, 0)
    const evidenceTotal = samples.reduce((sum, sample) => sum + sample.evidenceTotal, 0)
    const evidenceWithCitation = samples.reduce((sum, sample) => sum + sample.evidenceWithCitation, 0)
    const providerCalls = samples.reduce((sum, sample) => sum + sample.providerCalls, 0)
    const providerFailures = samples.reduce((sum, sample) => sum + sample.providerFailures, 0)
    const providerTimeouts = samples.reduce((sum, sample) => sum + sample.providerTimeouts, 0)
    const zeroEvaluated = samples.filter(sample => sample.zeroResult !== undefined)
    const zeroResults = zeroEvaluated.filter(sample => sample.zeroResult === true).length
    const answerEvaluated = samples.filter(sample => sample.answerSuccess !== undefined)
    const answerSuccesses = answerEvaluated.filter(sample => sample.answerSuccess === true).length

    return {
      generatedAt: now,
      windowMs: this.#windowMs ?? null,
      requests: samples.length,
      latency: {
        p50Ms: percentile(durations, 0.5),
        p95Ms: percentile(durations, 0.95),
        p99Ms: percentile(durations, 0.99),
      },
      citation: {
        precision: rate(citationValid, citationTotal),
        coverage: rate(evidenceWithCitation, evidenceTotal),
        total: citationTotal,
        valid: citationValid,
      },
      provider: {
        calls: providerCalls,
        failures: providerFailures,
        timeouts: providerTimeouts,
        failureRate: rate(providerFailures, providerCalls),
        timeoutRate: rate(providerTimeouts, providerCalls),
        zeroResultRate: rate(zeroResults, zeroEvaluated.length),
        zeroResultEvaluated: zeroEvaluated.length,
      },
      answer: {
        successRate: rate(answerSuccesses, answerEvaluated.length),
        evaluated: answerEvaluated.length,
        successes: answerSuccesses,
      },
    }
  }

  reset(): void {
    this.#samples.length = 0
  }
}

export function createObservability(options: ObservabilityOptions = {}): ObservabilityCollector {
  return new ObservabilityCollector(options)
}
