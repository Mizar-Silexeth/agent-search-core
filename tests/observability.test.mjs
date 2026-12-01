import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ObservabilityCollector,
  citationCounts,
  createObservability,
} from '../dist/src/observability/index.js'

function evidence(overrides = {}) {
  return {
    id: overrides.id ?? 'e1',
    provider: 'mock',
    kind: 'web',
    title: overrides.title ?? 'Evidence',
    url: overrides.url ?? 'https://example.com/e1',
    snippet: overrides.snippet ?? 'snippet',
    ...(overrides.content === undefined ? {} : { content: overrides.content }),
    score: overrides.score ?? 1,
    citations: overrides.citations ?? [],
    metadata: overrides.metadata ?? {},
  }
}

test('empty observability snapshot has null rates and zero counts', () => {
  const observability = createObservability({ clock: () => 1_000 })
  assert.deepEqual(observability.snapshot(), {
    generatedAt: 1_000,
    windowMs: null,
    requests: 0,
    latency: { p50Ms: null, p95Ms: null, p99Ms: null },
    citation: { precision: null, coverage: null, total: 0, valid: 0 },
    provider: { calls: 0, failures: 0, timeouts: 0, failureRate: null, timeoutRate: null, zeroResultRate: null, zeroResultEvaluated: 0 },
    answer: { successRate: null, evaluated: 0, successes: 0 },
  })
})

test('request count and nearest-index latency percentiles use the injected clock', () => {
  let now = 0
  const observability = new ObservabilityCollector({ clock: () => now })
  for (const durationMs of [10, 20, 30]) {
    now += 1
    observability.record({ durationMs })
  }
  const snapshot = observability.snapshot()
  assert.equal(snapshot.requests, 3)
  assert.equal(snapshot.generatedAt, 3)
  assert.deepEqual(snapshot.latency, { p50Ms: 20, p95Ms: 30, p99Ms: 30 })
})

test('citation precision and coverage count only verifiable quotes', () => {
  const observability = createObservability({ clock: () => 0 })
  observability.record({
    durationMs: 5,
    items: [
      evidence({
        content: 'alpha beta',
        citations: [
          { quote: 'alpha', start: 0, end: 5 },
          { quote: 'missing' },
        ],
      }),
      evidence({ id: 'e2', content: 'gamma', citations: [] }),
    ],
  })
  const snapshot = observability.snapshot()
  assert.deepEqual(snapshot.citation, { precision: 0.5, coverage: 0.5, total: 2, valid: 1 })
  assert.deepEqual(citationCounts([]), { total: 0, valid: 0, evidenceTotal: 0, evidenceWithCitation: 0 })
})

test('provider failure, timeout, zero-result, and answer success rates are independent', () => {
  const observability = createObservability({ clock: () => 0 })
  observability.record({
    durationMs: 5,
    items: [evidence({ content: 'alpha', citations: [{ quote: 'alpha' }] })],
    providerCalls: 2,
    providerFailures: 1,
    providerTimeouts: 1,
    answerSuccess: true,
  })
  observability.record({
    durationMs: 15,
    items: [],
    providerCalls: 1,
    answerSuccess: false,
  })
  const snapshot = observability.snapshot()
  assert.equal(snapshot.provider.calls, 3)
  assert.equal(snapshot.provider.failures, 1)
  assert.equal(snapshot.provider.timeouts, 1)
  assert.equal(snapshot.provider.failureRate, 1 / 3)
  assert.equal(snapshot.provider.timeoutRate, 1 / 3)
  assert.equal(snapshot.provider.zeroResultEvaluated, 2)
  assert.equal(snapshot.provider.zeroResultRate, 0.5)
  assert.equal(snapshot.answer.evaluated, 2)
  assert.equal(snapshot.answer.successes, 1)
  assert.equal(snapshot.answer.successRate, 0.5)
})

test('trailing window excludes expired samples', () => {
  let now = 0
  const observability = new ObservabilityCollector({ clock: () => now, windowMs: 40 })
  observability.record({ durationMs: 10 })
  now = 50
  observability.record({ durationMs: 20 })
  now = 60
  const snapshot = observability.snapshot()
  assert.equal(snapshot.windowMs, 40)
  assert.equal(snapshot.requests, 1)
  assert.equal(snapshot.latency.p50Ms, 20)
})

test('maxSamples bounds memory by dropping oldest samples', () => {
  const observability = new ObservabilityCollector({ clock: () => 0, maxSamples: 2 })
  observability.record({ durationMs: 10 })
  observability.record({ durationMs: 20 })
  observability.record({ durationMs: 30 })
  const snapshot = observability.snapshot()
  assert.equal(snapshot.requests, 2)
  assert.deepEqual(snapshot.latency, { p50Ms: 30, p95Ms: 30, p99Ms: 30 })
})

test('reset clears all retained samples', () => {
  const observability = createObservability({ clock: () => 0 })
  observability.record({ durationMs: 10, answerSuccess: true })
  observability.reset()
  const snapshot = observability.snapshot()
  assert.equal(snapshot.requests, 0)
  assert.equal(snapshot.answer.evaluated, 0)
  assert.equal(snapshot.latency.p50Ms, null)
})

test('invalid samples and options fail loudly', () => {
  const observability = createObservability({ clock: () => 0 })
  assert.throws(() => observability.record({ durationMs: -1 }), /durationMs/)
  assert.throws(() => observability.record({ durationMs: 1, providerCalls: 1, providerFailures: 2 }), /providerFailures/)
  assert.throws(() => observability.record({ durationMs: 1, providerCalls: 1, providerTimeouts: 2 }), /providerTimeouts/)
  assert.throws(() => createObservability({ windowMs: 0 }), /windowMs/)
  assert.throws(() => createObservability({ maxSamples: 0 }), /maxSamples/)
  assert.throws(() => createObservability({ clock: () => Number.NaN }).record({ durationMs: 1 }), /clock/)
})
