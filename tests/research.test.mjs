import assert from 'node:assert/strict'
import test from 'node:test'
import { ResearchLoop, coverageTerms } from '../dist/src/research/index.js'
import { itemChars, stableId } from '../dist/src/util.js'

function evidence(title, snippet, url = `https://example.com/${encodeURIComponent(title)}`) {
  return {
    id: stableId('mock', url),
    provider: 'mock',
    kind: 'web',
    title,
    url,
    snippet,
    score: 1,
    citations: [],
    metadata: {},
  }
}

function context(signal = new AbortController().signal) {
  return { signal, now: new Date(), requestId: 'research-test', config: {} }
}

function plannerFor(queriesByRound) {
  return {
    async plan({ round }) {
      return {
        queries: queriesByRound[round - 1] ?? [],
        kinds: ['web'],
        filters: {},
        strategy: 'deterministic',
        diagnostics: [],
      }
    },
  }
}

function retrieverFor(handler) {
  return {
    async retrieve(query) {
      const result = await handler(query)
      return { items: result, diagnostics: [] }
    },
  }
}

test('coverage terms keep identifiers and collapse short CJK runs', () => {
  assert.deepEqual(coverageTerms('Node v22.3.0 EADDRINUSE 解析慢'), ['node', 'v22.3.0', 'eaddrinuse', '解析慢'])
})

test('research loop accumulates evidence across normal plan-retrieve-assess-refine rounds', async () => {
  const planner = plannerFor([['alpha beta'], ['gamma']])
  const retriever = retrieverFor(query => [evidence(query.text, query.text)])
  const loop = new ResearchLoop(planner, retriever, { maxRounds: 3, targetCoverage: 1 })

  const result = await loop.run({ text: 'alpha beta gamma', kinds: ['web'] }, context())

  assert.equal(result.stopReason, 'coverage_target')
  assert.equal(result.partial, false)
  assert.equal(result.rounds.length, 2)
  assert.equal(result.items.length, 2)
  assert.equal(result.coverage, 1)
  assert.deepEqual(result.missingTerms, [])
  assert.deepEqual(result.rounds.map(round => round.newEvidence), [1, 1])
})

test('research loop stops early when the first round reaches the coverage target', async () => {
  const planner = plannerFor([['alpha beta']])
  const retriever = retrieverFor(() => [evidence('Complete', 'alpha beta')])
  const loop = new ResearchLoop(planner, retriever, { maxRounds: 4, targetCoverage: 1 })

  const result = await loop.run({ text: 'alpha beta' }, context())

  assert.equal(result.stopReason, 'coverage_target')
  assert.equal(result.rounds.length, 1)
  assert.equal(result.items.length, 1)
})

test('research loop returns partial evidence when a later round exceeds the deadline', async () => {
  const planner = plannerFor([['alpha'], ['beta']])
  const retriever = retrieverFor(query => query.text === 'alpha'
    ? [evidence('Alpha', 'alpha')]
    : new Promise(() => {}))
  const loop = new ResearchLoop(planner, retriever, { maxRounds: 3, deadlineMs: 80, targetCoverage: 1 })

  const startedAt = Date.now()
  const result = await loop.run({ text: 'alpha beta' }, context())

  assert.ok(Date.now() - startedAt < 1_000)
  assert.equal(result.stopReason, 'deadline')
  assert.equal(result.partial, true)
  assert.equal(result.items.length, 1)
  assert.ok(result.diagnostics.some(item => item.code === 'research_deadline_exceeded'))
})

test('research loop stops when a round adds no new evidence', async () => {
  const planner = plannerFor([['alpha one'], ['alpha two'], ['alpha three']])
  const duplicate = evidence('Alpha only', 'alpha', 'https://example.com/alpha')
  const retriever = retrieverFor(() => [duplicate])
  const loop = new ResearchLoop(planner, retriever, { maxRounds: 4, targetCoverage: 1, maxStaleRounds: 1 })

  const result = await loop.run({ text: 'alpha beta' }, context())

  assert.equal(result.stopReason, 'no_new_evidence')
  assert.equal(result.rounds.length, 2)
  assert.equal(result.items.length, 1)
  assert.deepEqual(result.rounds.map(round => round.newEvidence), [1, 0])
  assert.ok(result.diagnostics.some(item => item.code === 'research_no_new_evidence'))
})

test('research loop enforces the character budget and marks the result truncated', async () => {
  const first = evidence('First', 'alpha')
  const second = evidence('Second', 'alpha also')
  const planner = plannerFor([['alpha beta']])
  const retriever = retrieverFor(() => [first, second])
  const loop = new ResearchLoop(planner, retriever, {
    maxRounds: 3,
    targetCoverage: 1,
    maxChars: itemChars(first) + 5,
  })

  const result = await loop.run({ text: 'alpha beta' }, context())

  assert.equal(result.stopReason, 'char_budget')
  assert.equal(result.truncated, true)
  assert.equal(result.items.length, 1)
  assert.ok(itemChars(result.items[0]) <= itemChars(first) + 5)
  assert.ok(result.diagnostics.some(item => item.code === 'research_char_budget_exceeded'))
})

test('research loop stops at maxRounds while preserving all accumulated evidence', async () => {
  const planner = plannerFor([['alpha one'], ['alpha two']])
  const retriever = retrieverFor(query => [evidence(query.text, 'alpha')])
  const loop = new ResearchLoop(planner, retriever, { maxRounds: 2, targetCoverage: 1 })

  const result = await loop.run({ text: 'alpha beta' }, context())

  assert.equal(result.stopReason, 'max_rounds')
  assert.equal(result.partial, true)
  assert.equal(result.rounds.length, 2)
  assert.equal(result.items.length, 2)
  assert.ok(result.diagnostics.some(item => item.code === 'research_max_rounds'))
})

test('research loop validates budgets and coverage options', () => {
  const planner = plannerFor([['alpha']])
  const retriever = retrieverFor(() => [])
  assert.throws(() => new ResearchLoop(planner, retriever, { maxRounds: 0 }), /maxRounds/)
  assert.throws(() => new ResearchLoop(planner, retriever, { targetCoverage: 1.1 }), /targetCoverage/)
  assert.throws(() => new ResearchLoop(planner, retriever, { maxChars: -1 }), /maxChars/)
})

test('planner missing kinds returns invalid_plan and an empty partial result without retrieval', async () => {
  let retrieveHits = 0
  const planner = {
    async plan() {
      return {
        queries: ['alpha'],
        filters: {},
        strategy: 'deterministic',
        diagnostics: [],
      }
    },
  }
  const retriever = {
    async retrieve() {
      retrieveHits += 1
      return { items: [], diagnostics: [] }
    },
  }
  const loop = new ResearchLoop(planner, retriever, { targetCoverage: 1 })

  const result = await loop.run({ text: 'alpha' }, context())

  assert.equal(result.stopReason, 'error')
  assert.equal(result.partial, true)
  assert.deepEqual(result.items, [])
  assert.equal(retrieveHits, 0)
  assert.ok(result.diagnostics.some(item => item.code === 'research_invalid_plan'))
})

test('planner missing kinds after a valid round preserves partial evidence', async () => {
  const planner = {
    async plan({ round }) {
      if (round === 1) {
        return { queries: ['alpha'], kinds: ['web'], filters: {}, strategy: 'deterministic', diagnostics: [] }
      }
      return { queries: ['beta'], filters: {}, strategy: 'deterministic', diagnostics: [] }
    },
  }
  const retriever = retrieverFor(() => [evidence('Alpha', 'alpha')])
  const loop = new ResearchLoop(planner, retriever, { maxRounds: 3, targetCoverage: 1 })

  const result = await loop.run({ text: 'alpha beta' }, context())

  assert.equal(result.stopReason, 'error')
  assert.equal(result.partial, true)
  assert.equal(result.items.length, 1)
  assert.ok(result.diagnostics.some(item => item.code === 'research_invalid_plan'))
})

test('retriever items:null is isolated as research_retriever_failed', async () => {
  const planner = plannerFor([['alpha']])
  const retriever = { async retrieve() { return { items: null, diagnostics: [] } } }
  const loop = new ResearchLoop(planner, retriever, { targetCoverage: 1 })

  const result = await loop.run({ text: 'alpha' }, context())

  assert.equal(result.stopReason, 'no_new_evidence')
  assert.equal(result.partial, true)
  assert.deepEqual(result.items, [])
  assert.ok(result.diagnostics.some(item => item.code === 'research_retriever_failed'))
})

test('malformed retriever result does not discard a valid sibling query', async () => {
  const planner = plannerFor([['bad', 'good']])
  const retriever = {
    async retrieve(query) {
      return query.text === 'bad'
        ? { items: null, diagnostics: [] }
        : { items: [evidence('Good', 'alpha')], diagnostics: [] }
    },
  }
  const loop = new ResearchLoop(planner, retriever, { targetCoverage: 1 })

  const result = await loop.run({ text: 'alpha' }, context())

  assert.equal(result.stopReason, 'coverage_target')
  assert.equal(result.items.length, 1)
  assert.ok(result.diagnostics.some(item => item.code === 'research_retriever_failed'))
})

test('malformed evidence item is skipped without throwing', async () => {
  const planner = plannerFor([['alpha']])
  const retriever = { async retrieve() { return { items: [null], diagnostics: [] } } }
  const loop = new ResearchLoop(planner, retriever, { targetCoverage: 1 })

  const result = await loop.run({ text: 'alpha' }, context())

  assert.equal(result.stopReason, 'no_new_evidence')
  assert.deepEqual(result.items, [])
  assert.ok(result.diagnostics.some(item => item.code === 'research_retriever_failed'))
})
