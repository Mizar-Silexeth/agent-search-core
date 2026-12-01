import type { CacheHit, CacheStats, TtlLruCacheOptions } from './types.js'

interface StoredEntry<T> {
  readonly value: T
  readonly storedAt: number
  readonly expiresAt: number
}

export interface TtlLruSnapshot {
  readonly entries: number
  readonly hits: number
  readonly misses: number
  readonly expired: number
  readonly evictions: number
  readonly stores: number
}

/** Small Map-based LRU with per-entry TTL and an injectable clock. */
export class TtlLruCache<T = unknown> {
  readonly #maxEntries: number
  readonly #ttlMs: number
  readonly #clock: () => number
  readonly #entries = new Map<string, StoredEntry<T>>()
  #hits = 0
  #misses = 0
  #expired = 0
  #evictions = 0
  #stores = 0

  constructor(options: TtlLruCacheOptions = {}) {
    this.#maxEntries = options.maxEntries ?? 256
    if (!Number.isInteger(this.#maxEntries) || this.#maxEntries < 1) {
      throw new Error('maxEntries must be a positive integer')
    }
    this.#ttlMs = options.ttlMs ?? 300_000
    if (typeof this.#ttlMs !== 'number' || Number.isNaN(this.#ttlMs) || this.#ttlMs < 0) {
      throw new Error('ttlMs must be a non-negative number')
    }
    this.#clock = options.clock ?? Date.now
    if (typeof this.#clock !== 'function') throw new Error('clock must be a function')
  }

  get size(): number {
    return this.#entries.size
  }

  get maxEntries(): number {
    return this.#maxEntries
  }

  get ttlMs(): number {
    return this.#ttlMs
  }

  get(key: string): CacheHit<T> | undefined {
    const now = this.#now()
    const entry = this.#entries.get(key)
    if (entry === undefined) {
      this.#misses += 1
      return undefined
    }
    if (entry.expiresAt <= now) {
      this.#entries.delete(key)
      this.#expired += 1
      this.#misses += 1
      return undefined
    }

    // Refresh recency without extending TTL.
    this.#entries.delete(key)
    this.#entries.set(key, entry)
    this.#hits += 1
    return {
      value: entry.value,
      ageMs: Math.max(0, now - entry.storedAt),
      remainingMs: Math.max(0, entry.expiresAt - now),
      expiresAt: entry.expiresAt,
    }
  }

  peek(key: string): CacheHit<T> | undefined {
    const now = this.#now()
    const entry = this.#entries.get(key)
    if (entry === undefined) return undefined
    if (entry.expiresAt <= now) {
      this.#entries.delete(key)
      this.#expired += 1
      return undefined
    }
    return {
      value: entry.value,
      ageMs: Math.max(0, now - entry.storedAt),
      remainingMs: Math.max(0, entry.expiresAt - now),
      expiresAt: entry.expiresAt,
    }
  }

  set(key: string, value: T, ttlMs = this.#ttlMs): void {
    if (typeof ttlMs !== 'number' || Number.isNaN(ttlMs) || ttlMs < 0) {
      throw new Error('ttlMs must be a non-negative number')
    }
    const now = this.#now()
    this.#entries.delete(key)
    this.#entries.set(key, {
      value,
      storedAt: now,
      expiresAt: ttlMs === Infinity ? Infinity : now + ttlMs,
    })
    this.#stores += 1
    while (this.#entries.size > this.#maxEntries) {
      const oldest = this.#entries.keys().next().value
      if (oldest === undefined) break
      this.#entries.delete(oldest)
      this.#evictions += 1
    }
  }

  delete(key: string): boolean {
    return this.#entries.delete(key)
  }

  clear(): void {
    this.#entries.clear()
    this.#hits = 0
    this.#misses = 0
    this.#expired = 0
    this.#evictions = 0
    this.#stores = 0
  }

  snapshot(): TtlLruSnapshot {
    return {
      entries: this.#entries.size,
      hits: this.#hits,
      misses: this.#misses,
      expired: this.#expired,
      evictions: this.#evictions,
      stores: this.#stores,
    }
  }

  stats(): CacheStats {
    return {
      ...this.snapshot(),
      inFlight: 0,
      singleflightJoins: 0,
      loaderErrors: 0,
    }
  }

  #now(): number {
    const now = this.#clock()
    if (!Number.isFinite(now)) throw new Error('clock must return a finite number')
    return now
  }
}
