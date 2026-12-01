# Semantic exact-query cache prior-art and license gate

## Scope

A zero-dependency exact-query cache for semantic/provider search: TTL + LRU eviction, provider/query/options keying, singleflight duplicate suppression, per-caller abort handling, hit diagnostics, and an injectable clock. The cache wraps the existing `SearchProvider` contract and can be passed directly to `SearchOrchestrator`.

Review date: 2026-11-30 (UTC). No runtime package is added and no candidate source code is copied.

## Candidates inspected

### 1. quick-lru

- Repository: https://github.com/sindresorhus/quick-lru
- License: MIT, verified from `package.json` version `8.0.0`.
- Maintenance: public commit feed showed `8.0.0` at `2026-11-14T19:42:44Z`.
- Exact source inspected: `index.js`, especially `get()`, `set()`, `#getLiveItem()`, `#deleteIfExpired()`, and the two-Map recency rotation.
- Decision: **reimplement** a smaller single-Map LRU with TTL. The project needs injectable time and deterministic tests, while quick-lru calls `Date.now()` directly and exposes a larger API surface than this cache requires.
- Risks: a hand-written LRU can subtly refresh TTL on read or evict the wrong entry. Tests explicitly cover read-recency without TTL extension, expiry boundaries, and least-recently-used eviction.

### 2. Go `x/sync/singleflight`

- Repository: https://github.com/golang/sync
- License: BSD-3-Clause, verified from `LICENSE`.
- Maintenance: public commit feed showed activity through `2026-10-15T16:17:03Z`.
- Exact source inspected: `singleflight/singleflight.go`, especially `Group.Do()`, `Group.DoChan()`, `Group.doCall()`, and the shared `call` struct.
- Decision: **adapt the pattern**, not the code. JavaScript promises replace wait groups/channels; the implementation adds per-waiter abort tracking so one caller leaving does not cancel work still needed by another.
- Risks: promise singleflight can leak waiters or cache aborted work. The implementation removes settled flights, aborts the underlying call only when the final waiter leaves, and never stores aborted or rejected results.

### 3. Node.js AbortSignal / AbortController

- Official API: https://nodejs.org/api/globals.html
- License: Node.js is MIT.
- Maintenance: official Node 24.x documentation; local runtime is Node `v24.20.0`.
- Exact API inspected: `AbortSignal.any(signals)`, `abortSignal.reason`, `abortSignal.throwIfAborted()`, and the `abort` event contract.
- Decision: **depend** on the Node standard library. The implementation uses `throwIfAborted()`, `reason`, and explicit `{ once: true }` listeners; callers may still compose signals with `AbortSignal.any()`.
- Risks: abort listeners can leak if not removed. Every waiter path removes its listener in `finally`; pre-aborted callers reject before any provider work starts.

## Rejected dependency option

`lru-cache` was also inspected. Current `11.5.4` declares `BlueOak-1.0.0`, and inspected `10.2.2` declares ISC. Neither matches this project's MIT/Apache-2.0/BSD dependency allowlist, so it is not copied or used.

## Implementation decision

Use `node:crypto` only for cache-key hashing. Keys canonically serialize provider id, normalized query, and `context.config`; request ids, clocks, deadlines, and signals are excluded. Values are cloned with `structuredClone` on cache boundaries to prevent caller mutation. The wrapper preserves the underlying provider id/kinds and adds `semantic_cache_hit` / `semantic_cache_miss` diagnostics without changing shared contracts.

## Verification boundary

Tests use deterministic in-memory providers, deferred promises, abort controllers, and an injected clock. No network or live model/provider is required.

## Implemented API

- `ExactQueryCache<T>` — TTL/LRU cache plus abort-aware singleflight.
- `TtlLruCache<T>` — standalone Map-based LRU/TTL primitive with injectable clock.
- `CachedProvider` / `createCachedProvider()` / `withSemanticCache()` — drop-in `SearchProvider` wrapper.
- `canonicalStringify()` / `hashCacheKey()` — deterministic provider/query/options keying.
- `CachedProviderOptions` — `ttlMs`, `maxEntries`, `clock`, shared `cache`, `shouldCache`, custom `key`, and diagnostics toggle.

Default keys include provider id, whitespace-normalized query text, sorted kinds, filters, limit, locale, and `context.config`. Request ids, clocks, deadlines, and signals are excluded. Cache values are cloned with `structuredClone` by default.

## Abort and singleflight semantics

Concurrent identical misses share one provider call. Each waiter retains its own abort signal: one caller leaving does not cancel work still needed by another. When the final waiter leaves, the underlying signal is aborted, the flight is removed, and no value is cached. `clear()` also rejects in-flight waiters. Rejected or aborted loads are never stored.

## Orchestrator integration example

```ts
import { createCachedProvider } from './src/cache/index.js'
import { SearchOrchestrator } from './src/orchestrator.js'
import type { SearchProvider } from './src/types.js'

const cached = createCachedProvider(provider as SearchProvider, {
  ttlMs: 300_000,
  maxEntries: 1_000,
  clock: () => Date.now(),
})

const orchestrator = new SearchOrchestrator([cached])
```

The wrapper keeps the underlying provider id and kinds, so existing registries and orchestrators need no contract changes. Hits add a `semantic_cache_hit` diagnostic; misses and singleflight joins add `semantic_cache_miss` and `semantic_cache_singleflight`.

## Verification

Commands run from the repository root on 2026-11-30:

```bash
npm run build
node --test tests/cache.test.mjs
npm run typecheck
```

Results: all exited 0; cache tests reported `tests 12`, `pass 12`, `fail 0`, `skipped 0`. Coverage includes TTL expiry boundaries, LRU eviction, provider/query/options keying, singleflight, pre-abort, partial and final waiter abort, clear cancellation, error non-caching, bypass/custom keys, clone isolation, and `SearchOrchestrator` integration.
