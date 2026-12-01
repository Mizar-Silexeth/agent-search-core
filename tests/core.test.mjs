import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ProviderError,
  ProviderRegistry,
  SearchOrchestrator,
  applyCharBudget,
  createArxivProvider,
  createDocsProvider,
  createGithubProvider,
  createKnowledgeProvider,
  createNewsProvider,
  createNpmProvider,
  createProviderRegistry,
  createSecurityProvider,
  createSiteProvider,
  dedupeEvidence,
  itemChars,
  rankEvidence,
  registerProvider,
  stableId,
  validateEvidence,
} from '../dist/src/index.js'

function evidence(overrides = {}) {
  return {
    id: stableId('mock', overrides.url ?? overrides.title ?? 'item'),
    provider: 'mock',
    kind: 'web',
    title: overrides.title ?? 'Mock result',
    ...(overrides.url === undefined ? {} : { url: overrides.url }),
    snippet: overrides.snippet ?? 'Mock snippet',
    score: overrides.score ?? 1,
    citations: [],
    metadata: {},
    ...overrides,
  }
}

function context(signal = new AbortController().signal) {
  return { signal, now: new Date(), requestId: 'r1', config: {} }
}

test('registry rejects duplicate and invalid providers', () => {
  const registry = new ProviderRegistry()
  const provider = { id: 'mock', kinds: ['web'], search: async () => ({ items: [], diagnostics: [] }) }
  registry.register(provider)
  assert.throws(() => registry.register(provider), /already registered/)
  assert.deepEqual(registry.list(), [provider])
  assert.throws(() => registry.register({ id: '', kinds: ['web'], search: async () => ({ items: [], diagnostics: [] }) }), /non-empty/)
  assert.throws(() => registry.register({ id: 'bad', kinds: [], search: async () => ({ items: [], diagnostics: [] }) }), /at least one kind/)
})

test('package entry exports provider factories and registration helpers', () => {
  assert.equal(typeof createGithubProvider, 'function')
  assert.equal(typeof createNpmProvider, 'function')
  assert.equal(typeof createArxivProvider, 'function')
  assert.equal(typeof createDocsProvider, 'function')
  assert.equal(typeof createSecurityProvider, 'function')
  assert.equal(typeof createNewsProvider, 'function')
  assert.equal(typeof createSiteProvider, 'function')
  assert.equal(typeof createKnowledgeProvider, 'function')
  const provider = { id: 'mock', kinds: ['web'], search: async () => ({ items: [], diagnostics: [] }) }
  const registry = createProviderRegistry(provider)
  assert.equal(registerProvider(registry, { id: 'other', kinds: ['web'], search: async () => ({ items: [], diagnostics: [] }) }).list().length, 2)
})

test('orchestrator isolates provider failures and preserves ProviderError semantics', async () => {
  const good = {
    id: 'good',
    kinds: ['web'],
    search: async () => ({ items: [evidence({ title: 'Good' })], diagnostics: [] }),
  }
  const bad = {
    id: 'bad',
    kinds: ['web'],
    search: async () => { throw new ProviderError('bad', 'upstream_timeout', 'boom', true) },
  }
  const orchestrator = new SearchOrchestrator([good, bad])
  const response = await orchestrator.search({ text: 'mock', kinds: ['web'] }, context())
  assert.equal(response.items.length, 1)
  assert.equal(response.diagnostics.length, 1)
  assert.equal(response.diagnostics[0].provider, 'bad')
  assert.equal(response.diagnostics[0].code, 'upstream_timeout')
  assert.equal(response.diagnostics[0].retryable, true)
})

test('dedupe keys by kind and canonical URL and never mixes content/citations', () => {
  const first = evidence({
    url: 'https://example.com/a?utm_source=x',
    snippet: 'short',
    content: 'first content',
    citations: [{ quote: 'first', start: 0, end: 5 }],
  })
  const second = evidence({
    url: 'https://example.com/a',
    snippet: 'a much longer snippet',
    score: 2,
    provider: 'other',
    content: 'second content',
    citations: [{ quote: 'second', start: 0, end: 6 }],
  })
  const merged = dedupeEvidence([first, second])
  assert.equal(merged.length, 1)
  assert.equal(merged[0].content, 'second content')
  assert.deepEqual(merged[0].citations, [{ quote: 'second', start: 0, end: 6 }])
  assert.deepEqual(new Set(merged[0].metadata.providers), new Set(['mock', 'other']))

  const docs = evidence({ ...second, kind: 'docs', provider: 'docs' })
  assert.equal(dedupeEvidence([first, docs]).length, 2)
})

test('evidence validator strips unverifiable content and citations', () => {
  const noCitation = validateEvidence(evidence({ content: 'plain content', citations: [] }))
  assert.equal(noCitation.item.content, undefined)
  assert.deepEqual(noCitation.item.citations, [])
  assert.ok(noCitation.issues.some(issue => issue.code === 'content_without_valid_citation'))

  const badOffset = validateEvidence(evidence({
    content: 'abcdef',
    citations: [{ quote: 'abc', start: 1, end: 4 }],
  }))
  assert.equal(badOffset.item.content, undefined)
  assert.ok(badOffset.issues.some(issue => issue.code === 'invalid_citation'))

  const valid = validateEvidence(evidence({
    content: 'abcdef',
    citations: [{ quote: 'abc', start: 0, end: 3 }, { quote: 'def', start: 3, end: 6 }],
  }))
  assert.equal(valid.item.content, 'abcdef')
  assert.equal(valid.item.citations.length, 2)

  const citationOnly = validateEvidence(evidence({ citations: [{ quote: 'locator only' }] }))
  assert.deepEqual(citationOnly.item.citations, [])
  assert.ok(citationOnly.issues.some(issue => issue.code === 'citations_without_content'))
})

test('RRF fusion prevents low-scale providers from being starved', async () => {
  const providers = [
    { id: 'github', kinds: ['github'], search: async () => ({ items: [evidence({ provider: 'github', kind: 'github', title: 'GitHub top', score: 1000 })], diagnostics: [] }) },
    { id: 'arxiv', kinds: ['arxiv'], search: async () => ({ items: [evidence({ provider: 'arxiv', kind: 'arxiv', title: 'Arxiv top', score: 0.01 })], diagnostics: [] }) },
    { id: 'npm', kinds: ['npm'], search: async () => ({ items: [evidence({ provider: 'npm', kind: 'npm', title: 'Npm top', score: 0.5 })], diagnostics: [] }) },
    { id: 'knowledge', kinds: ['knowledge'], search: async () => ({ items: [evidence({ provider: 'knowledge', kind: 'knowledge', title: 'Knowledge top', score: 0.8 })], diagnostics: [] }) },
  ]
  const orchestrator = new SearchOrchestrator(providers, { defaultLimit: 4 })
  const response = await orchestrator.search({ text: 'mixed', kinds: ['github', 'arxiv', 'npm', 'knowledge'] }, context())
  assert.equal(response.items.length, 4)
  assert.deepEqual(new Set(response.items.map(item => item.provider)), new Set(['github', 'arxiv', 'npm', 'knowledge']))
  assert.equal(rankEvidence(response.items).length, 4)
})

test('global item and diagnostic budgets return partial results with diagnostics', async () => {
  const provider = {
    id: 'budget',
    kinds: ['web'],
    search: async () => ({
      items: [1, 2, 3].map(index => evidence({ title: `Budget ${index}`, url: `https://example.com/${index}` })),
      diagnostics: [1, 2, 3, 4].map(index => ({ level: 'info', code: `d${index}`, message: `d${index}`, provider: 'budget' })),
    }),
  }
  const itemLimited = new SearchOrchestrator([provider], { maxTotalItems: 2, maxDiagnostics: 10, defaultLimit: 5 })
  const itemResponse = await itemLimited.search({ text: 'budget' }, context())
  assert.equal(itemResponse.items.length, 2)
  assert.equal(itemResponse.truncated, true)
  assert.ok(itemResponse.diagnostics.some(item => item.code === 'items_budget_exceeded'))

  const diagnosticLimited = new SearchOrchestrator([provider], { maxTotalItems: 10, maxDiagnostics: 2, defaultLimit: 5 })
  const diagnosticResponse = await diagnosticLimited.search({ text: 'budget' }, context())
  assert.equal(diagnosticResponse.diagnostics.length, 2)
  assert.ok(diagnosticResponse.diagnostics.some(item => item.code === 'diagnostics_budget_exceeded'))
})

test('global deadline aborts a hanging provider and returns a diagnostic', async () => {
  const hanging = { id: 'hang', kinds: ['web'], search: () => new Promise(() => {}) }
  const orchestrator = new SearchOrchestrator([hanging], { deadlineMs: 20 })
  const startedAt = Date.now()
  const response = await orchestrator.search({ text: 'deadline' }, context())
  assert.ok(Date.now() - startedAt < 1_000)
  assert.equal(response.items.length, 0)
  assert.equal(response.truncated, true)
  assert.ok(response.diagnostics.some(item => item.code === 'deadline_exceeded'))
})

test('options and query limits are validated', async () => {
  assert.throws(() => new SearchOrchestrator([], { maxConcurrency: Number.NaN }), /maxConcurrency/)
  assert.throws(() => new SearchOrchestrator([], { maxChars: -1 }), /maxChars/)
  const orchestrator = new SearchOrchestrator([])
  await assert.rejects(orchestrator.search({ text: 'x', limit: 0 }, context()), /defaultLimit/)
})

test('character budget handles zero and tiny budgets without exceeding the cap', () => {
  const item = evidence({ title: 'Long title', snippet: 'x'.repeat(500) })
  const zero = applyCharBudget([item], 0)
  assert.equal(zero.items.length, 0)
  assert.equal(zero.truncated, true)

  const tiny = applyCharBudget([item], 4)
  assert.equal(tiny.items.length, 0)
  assert.equal(tiny.truncated, true)

  const exactFixed = applyCharBudget([item], item.title.length)
  assert.equal(exactFixed.items.length, 1)
  assert.equal(exactFixed.items[0].snippet, '')
  assert.ok(itemChars(exactFixed.items[0]) <= item.title.length)
})
