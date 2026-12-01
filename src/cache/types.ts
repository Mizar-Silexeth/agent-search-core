import type {
  ProviderResult,
  SearchContext,
  SearchProvider,
  SearchQuery,
} from '../types.js'
import type { ExactQueryCache } from './exact-query-cache.js'

export interface TtlLruCacheOptions {
  readonly maxEntries?: number
  readonly ttlMs?: number
  /** Monotonic or wall-clock milliseconds. Defaults to `Date.now`. */
  readonly clock?: () => number
}

export interface CacheHit<T> {
  readonly value: T
  readonly ageMs: number
  readonly remainingMs: number
  readonly expiresAt: number
}

export interface CacheStats {
  readonly entries: number
  readonly inFlight: number
  readonly hits: number
  readonly misses: number
  readonly expired: number
  readonly evictions: number
  readonly stores: number
  readonly singleflightJoins: number
  readonly loaderErrors: number
}

export interface ExactQueryCacheOptions extends TtlLruCacheOptions {
  /** Clone values on cache boundaries. Defaults to true. */
  readonly clone?: boolean
}

export interface CacheLookup<T> {
  readonly value: T
  readonly status: 'hit' | 'miss' | 'shared'
  readonly ageMs?: number
}

export interface CachedProviderOptions extends ExactQueryCacheOptions {
  /** Share one cache instance across multiple wrapped providers. */
  readonly cache?: ExactQueryCache<ProviderResult>
  /** Return false to bypass caching for a request. */
  readonly shouldCache?: (query: SearchQuery, context: SearchContext) => boolean
  /** Custom key material. Provider id is added by the wrapper. */
  readonly key?: (query: SearchQuery, context: SearchContext) => unknown
  /** Add cache hit/miss/singleflight diagnostics. Defaults to true. */
  readonly diagnostics?: boolean
}

export interface CachedSearchProvider extends SearchProvider {
  readonly cache: ExactQueryCache<ProviderResult>
  clear(): void
  stats(): CacheStats
}
