import type {
  ProviderDiagnostic,
  ProviderResult,
  SearchContext,
  SearchKind,
  SearchProvider,
  SearchQuery,
} from '../types.js'
import { ExactQueryCache } from './exact-query-cache.js'
import { hashCacheKey, normalizeCacheQuery } from './key.js'
import type { CacheStats, CachedProviderOptions, CachedSearchProvider } from './types.js'

/** Drop-in SearchProvider wrapper that caches exact provider/query/options matches. */
export class CachedProvider implements CachedSearchProvider {
  readonly id: string
  readonly kinds: readonly SearchKind[]
  readonly cache: ExactQueryCache<ProviderResult>
  readonly #provider: SearchProvider
  readonly #options: CachedProviderOptions

  constructor(provider: SearchProvider, options: CachedProviderOptions = {}) {
    this.#provider = provider
    this.id = provider.id
    this.kinds = [...provider.kinds]
    this.#options = options
    this.cache = options.cache ?? new ExactQueryCache<ProviderResult>(options)
  }

  async search(query: SearchQuery, context: SearchContext): Promise<ProviderResult> {
    context.signal.throwIfAborted()
    if (this.#options.shouldCache?.(query, context) === false) {
      return this.#provider.search(query, context)
    }

    const cacheKey = hashCacheKey({
      provider: this.id,
      ...(this.#options.key === undefined
        ? { query: normalizeCacheQuery(query), config: context.config }
        : { custom: this.#options.key(query, context) }),
    })
    const lookup = await this.cache.getOrCreate(
      cacheKey,
      context.signal,
      signal => this.#provider.search(query, { ...context, signal }),
    )
    const diagnostic = this.#diagnostic(cacheKey, lookup.status, lookup.ageMs)
    return {
      items: lookup.value.items,
      diagnostics: diagnostic === undefined
        ? lookup.value.diagnostics
        : [...lookup.value.diagnostics, diagnostic],
    }
  }

  clear(): void {
    this.cache.clear()
  }

  stats(): CacheStats {
    return this.cache.stats()
  }

  #diagnostic(
    cacheKey: string,
    status: 'hit' | 'miss' | 'shared',
    ageMs?: number,
  ): ProviderDiagnostic | undefined {
    if (this.#options.diagnostics === false) return undefined
    if (status === 'hit') {
      return {
        level: 'info',
        code: 'semantic_cache_hit',
        message: 'Exact-query cache hit.',
        provider: this.id,
        metadata: {
          cacheKey,
          ageMs: ageMs ?? 0,
          ttlMs: this.cache.ttlMs,
        },
      }
    }
    if (status === 'shared') {
      return {
        level: 'info',
        code: 'semantic_cache_singleflight',
        message: 'Joined an in-flight exact-query cache load.',
        provider: this.id,
        metadata: { cacheKey },
      }
    }
    return {
      level: 'info',
      code: 'semantic_cache_miss',
      message: 'Exact-query cache miss.',
      provider: this.id,
      metadata: { cacheKey, ttlMs: this.cache.ttlMs },
    }
  }
}

export function createCachedProvider(
  provider: SearchProvider,
  options: CachedProviderOptions = {},
): CachedProvider {
  return new CachedProvider(provider, options)
}

export const withSemanticCache = createCachedProvider
