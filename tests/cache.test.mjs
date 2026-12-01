import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ExactQueryCache,
  createCachedProvider,
} from '../dist/src/cache/index.js'
import { SearchOrchestrator } from '../dist/src/orchestrator.js'

function context(config = {}, overrides = {}) {
  return {
    signal: new AbortController().signal,
    now: new Date('2026-01-01T00:00:00.000Z'),
    requestId: 'cache-test',
    config,
    ...overrides,
  }
}

function result(label, diagnostics = []) {
  return {
    items: [{
      id: label,
      provider: 'mock',
      kind: 'web',
      title: label,
      snippet: label,
      score: 1,
      citations: [],
      metadata: { label },
    }],
    diagnostics,
  }
}

function mockProvider(search, id = 'mock') {
  return { id, kinds: ['web'], search }
}

function deferred() {
  let resolve
  let reject
  const promise = new Promise((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

test('TTL uses the injected clock and emits hit diagnostics without extending expiry', async () => {
  let now = 1_000
  let calls = 0
  const provider = createCachedProvider(mockProvider(async () => result(`call-${++calls}`)), {
    ttlMs: 100,
    clock: () => now,
  })

  const first = await provider.search({ text: 'alpha' }, context())
  assert.equal(first.items[0].id, 'call-1')
  assert.equal(first.diagnostics.some(item => item.code === 'semantic_cache_miss'), true)

  now = 1_050
  const second = await provider.search({ text: 'alpha' }, context())
  assert.equal(second.items[0].id, 'call-1')
  const hit = second.diagnostics.find(item => item.code === 'semantic_cache_hit')
  assert.equal(hit?.metadata.ageMs, 50)
  assert.equal(hit?.metadata.ttlMs, 100)

  now = 1_100
  const third = await provider.search({ text: 'alpha' }, context())
  assert.equal(third.items[0].id, 'call-2')
  assert.equal(calls, 2)
  assert.equal(provider.stats().hits, 1)
  assert.equal(provider.stats().misses, 2)
  assert.equal(provider.stats().expired, 1)
})

test('LRU evicts the least recently used entry', async () => {
  let calls = 0
  const provider = createCachedProvider(mockProvider(async query => result(`call-${++calls}:${query.text}`)), {
    maxEntries: 2,
    ttlMs: 60_000,
    clock: () => 0,
  })

  await provider.search({ text: 'a' }, context())
  await provider.search({ text: 'b' }, context())
  await provider.search({ text: 'a' }, context())
  await provider.search({ text: 'c' }, context())
  await provider.search({ text: 'a' }, context())
  const b = await provider.search({ text: 'b' }, context())

  assert.equal(calls, 4)
  assert.equal(b.diagnostics.some(item => item.code === 'semantic_cache_miss'), true)
  assert.equal(provider.stats().evictions, 2)
  assert.equal(provider.stats().hits, 2)
})

test('cache keys include provider id, normalized query, and context options', async () => {
  const cache = new ExactQueryCache({ clock: () => 0 })
  let oneCalls = 0
  let twoCalls = 0
  const one = createCachedProvider(mockProvider(async () => result(`one-${++oneCalls}`), 'one'), { cache })
  const two = createCachedProvider(mockProvider(async () => result(`two-${++twoCalls}`), 'two'), { cache })

  await one.search({ text: '  hello   world ' }, context({ model: 'a' }))
  await one.search({ text: 'hello world' }, context({ model: 'a' }))
  await one.search({ text: 'hello world' }, context({ model: 'b' }))
  await two.search({ text: 'hello world' }, context({ model: 'a' }))

  assert.equal(oneCalls, 2)
  assert.equal(twoCalls, 1)
  assert.equal(cache.stats().hits, 1)
  assert.equal(cache.stats().misses, 3)
})

test('singleflight shares one in-flight provider call', async () => {
  const pending = deferred()
  let calls = 0
  const provider = createCachedProvider(mockProvider(async () => {
    calls += 1
    return pending.promise
  }))

  const first = provider.search({ text: 'same' }, context({}, { requestId: 'first' }))
  const second = provider.search({ text: 'same' }, context({}, { requestId: 'second' }))
  await Promise.resolve()
  assert.equal(calls, 1)

  pending.resolve(result('shared'))
  const [left, right] = await Promise.all([first, second])
  assert.equal(left.items[0].id, 'shared')
  assert.equal(right.items[0].id, 'shared')
  assert.equal(left.diagnostics.some(item => item.code === 'semantic_cache_miss'), true)
  assert.equal(right.diagnostics.some(item => item.code === 'semantic_cache_singleflight'), true)
  assert.equal(provider.stats().singleflightJoins, 1)
})

test('pre-aborted calls reject before invoking the provider', async () => {
  let calls = 0
  const provider = createCachedProvider(mockProvider(async () => {
    calls += 1
    return result('unexpected')
  }))
  const controller = new AbortController()
  controller.abort(new Error('stop'))

  await assert.rejects(
    provider.search({ text: 'alpha' }, context({}, { signal: controller.signal })),
    /stop/,
  )
  assert.equal(calls, 0)
})

test('aborting one waiter does not cancel work needed by another waiter', async () => {
  const pending = deferred()
  let calls = 0
  let providerSignal
  const provider = createCachedProvider(mockProvider(async (_query, ctx) => {
    calls += 1
    providerSignal = ctx.signal
    return pending.promise
  }))

  const firstController = new AbortController()
  const secondController = new AbortController()
  const first = provider.search({ text: 'same' }, context({}, { signal: firstController.signal }))
  const second = provider.search({ text: 'same' }, context({}, { signal: secondController.signal }))
  await Promise.resolve()
  assert.equal(calls, 1)

  firstController.abort(new Error('first left'))
  await assert.rejects(first, /first left/)
  assert.equal(providerSignal.aborted, false)

  pending.resolve(result('survivor'))
  const survived = await second
  assert.equal(survived.items[0].id, 'survivor')
  const cached = await provider.search({ text: 'same' }, context())
  assert.equal(cached.items[0].id, 'survivor')
  assert.equal(calls, 1)
})

test('aborting the final waiter aborts the underlying load and does not cache it', async () => {
  const firstPending = deferred()
  let calls = 0
  let firstSignal
  const provider = createCachedProvider(mockProvider(async (_query, ctx) => {
    calls += 1
    if (calls === 1) {
      firstSignal = ctx.signal
      return firstPending.promise
    }
    return result('fresh')
  }))

  const firstController = new AbortController()
  const secondController = new AbortController()
  const first = provider.search({ text: 'same' }, context({}, { signal: firstController.signal }))
  const second = provider.search({ text: 'same' }, context({}, { signal: secondController.signal }))
  await Promise.resolve()
  firstController.abort(new Error('first left'))
  secondController.abort(new Error('second left'))
  await Promise.all([assert.rejects(first, /first left/), assert.rejects(second, /second left/)])
  await Promise.resolve()
  assert.equal(firstSignal.aborted, true)
  assert.equal(provider.stats().inFlight, 0)

  const recovered = await provider.search({ text: 'same' }, context())
  assert.equal(recovered.items[0].id, 'fresh')
  assert.equal(calls, 2)
})

test('provider errors are not cached', async () => {
  let calls = 0
  const provider = createCachedProvider(mockProvider(async () => {
    calls += 1
    if (calls === 1) throw new Error('upstream failed')
    return result('recovered')
  }))

  await assert.rejects(provider.search({ text: 'alpha' }, context()), /upstream failed/)
  const recovered = await provider.search({ text: 'alpha' }, context())
  assert.equal(recovered.items[0].id, 'recovered')
  assert.equal(calls, 2)
  assert.equal(provider.stats().loaderErrors, 1)
})

test('clear rejects in-flight waiters and empties the cache', async () => {
  const pending = deferred()
  let providerSignal
  const provider = createCachedProvider(mockProvider(async (_query, ctx) => {
    providerSignal = ctx.signal
    return pending.promise
  }))

  const search = provider.search({ text: 'alpha' }, context())
  await Promise.resolve()
  provider.clear()
  await assert.rejects(search, /cache cleared/)
  assert.equal(providerSignal.aborted, true)
  assert.equal(provider.stats().entries, 0)
  assert.equal(provider.stats().inFlight, 0)
})

test('shouldCache bypasses storage and custom keys can intentionally coalesce queries', async () => {
  let calls = 0
  const provider = createCachedProvider(mockProvider(async query => result(`call-${++calls}:${query.text}`)), {
    clock: () => 0,
    shouldCache: query => query.text !== 'skip',
    key: query => query.filters?.metadata?.bucket ?? query.text,
  })

  await provider.search({ text: 'skip' }, context())
  await provider.search({ text: 'skip' }, context())
  assert.equal(calls, 2)
  assert.equal(provider.stats().entries, 0)

  await provider.search({ text: 'first', filters: { metadata: { bucket: 'shared' } } }, context())
  await provider.search({ text: 'second', filters: { metadata: { bucket: 'shared' } } }, context())
  assert.equal(calls, 3)
  assert.equal(provider.stats().hits, 1)
})

test('cached values are cloned so callers cannot mutate future hits', async () => {
  const provider = createCachedProvider(mockProvider(async () => result('original')), { clock: () => 0 })
  const first = await provider.search({ text: 'alpha' }, context())
  first.items[0].metadata.label = 'mutated'
  const second = await provider.search({ text: 'alpha' }, context())
  assert.equal(second.items[0].metadata.label, 'original')
})

test('cached provider integrates with SearchOrchestrator and surfaces hit diagnostics', async () => {
  let calls = 0
  const cached = createCachedProvider(mockProvider(async () => result(`call-${++calls}`)), { clock: () => 0 })
  const orchestrator = new SearchOrchestrator([cached])

  const first = await orchestrator.search({ text: 'alpha', kinds: ['web'] }, context({ model: 'x' }))
  const second = await orchestrator.search({ text: 'alpha', kinds: ['web'] }, context({ model: 'x' }))

  assert.equal(calls, 1)
  assert.equal(first.items[0].id, 'call-1')
  assert.equal(second.items[0].id, 'call-1')
  assert.equal(second.diagnostics.some(item => item.code === 'semantic_cache_hit'), true)
})
