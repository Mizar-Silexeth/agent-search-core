import type { SearchKind, SearchProvider } from './types.js'

const SEARCH_KINDS = new Set<SearchKind>([
  'web', 'github', 'npm', 'arxiv', 'docs', 'security', 'news', 'site', 'knowledge',
])

export function assertSearchProvider(provider: SearchProvider): void {
  if (provider === null || typeof provider !== 'object') throw new Error('provider must be an object')
  if (typeof provider.id !== 'string' || provider.id.trim() === '') throw new Error('provider.id must be a non-empty string')
  if (!Array.isArray(provider.kinds) || provider.kinds.length === 0) throw new Error(`provider ${provider.id} must declare at least one kind`)
  if (provider.kinds.some(kind => !SEARCH_KINDS.has(kind))) throw new Error(`provider ${provider.id} declares an unknown kind`)
  if (typeof provider.search !== 'function') throw new Error(`provider ${provider.id} must implement search()`)
}

export class ProviderRegistry {
  readonly #providers = new Map<string, SearchProvider>()

  register(provider: SearchProvider): this {
    assertSearchProvider(provider)
    if (this.#providers.has(provider.id)) throw new Error(`provider already registered: ${provider.id}`)
    this.#providers.set(provider.id, provider)
    return this
  }

  get(id: string): SearchProvider | undefined {
    return this.#providers.get(id)
  }

  list(): SearchProvider[] {
    return [...this.#providers.values()]
  }
}

export function createProviderRegistry(...providers: readonly SearchProvider[]): ProviderRegistry {
  const registry = new ProviderRegistry()
  for (const provider of providers) registry.register(provider)
  return registry
}

export function registerProvider(registry: ProviderRegistry, provider: SearchProvider): ProviderRegistry {
  return registry.register(provider)
}
