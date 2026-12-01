import { TtlLruCache } from './ttl-lru.js'
import type {
  CacheLookup,
  CacheStats,
  ExactQueryCacheOptions,
} from './types.js'

interface Flight<T> {
  readonly key: string
  readonly controller: AbortController
  promise: Promise<T>
  waiters: number
  settled: boolean
  cancelled: boolean
}

/** TTL/LRU exact-value cache with abort-aware singleflight loads. */
export class ExactQueryCache<T = unknown> {
  readonly #cache: TtlLruCache<T>
  readonly #inflight = new Map<string, Flight<T>>()
  readonly #clone: boolean
  #singleflightJoins = 0
  #loaderErrors = 0

  constructor(options: ExactQueryCacheOptions = {}) {
    this.#cache = new TtlLruCache<T>(options)
    this.#clone = options.clone ?? true
  }

  get size(): number {
    return this.#cache.size
  }

  get inFlight(): number {
    return this.#inflight.size
  }

  get ttlMs(): number {
    return this.#cache.ttlMs
  }

  get maxEntries(): number {
    return this.#cache.maxEntries
  }

  get(key: string) {
    const hit = this.#cache.get(key)
    if (hit === undefined) return undefined
    return { ...hit, value: this.#cloneValue(hit.value) }
  }

  set(key: string, value: T, ttlMs?: number): void {
    this.#cache.set(key, this.#cloneValue(value), ttlMs)
  }

  delete(key: string): boolean {
    return this.#cache.delete(key)
  }

  clear(): void {
    this.#cache.clear()
    this.#singleflightJoins = 0
    this.#loaderErrors = 0
    for (const flight of this.#inflight.values()) {
      flight.cancelled = true
      flight.controller.abort(new Error('exact-query cache cleared'))
    }
    this.#inflight.clear()
  }

  async getOrCreate(
    key: string,
    signal: AbortSignal,
    loader: (signal: AbortSignal) => Promise<T>,
  ): Promise<CacheLookup<T>> {
    signal.throwIfAborted()
    const hit = this.#cache.get(key)
    if (hit !== undefined) {
      return {
        value: this.#cloneValue(hit.value),
        status: 'hit',
        ageMs: hit.ageMs,
      }
    }

    const existing = this.#inflight.get(key)
    if (existing !== undefined && !existing.cancelled && !existing.controller.signal.aborted) {
      this.#singleflightJoins += 1
      existing.waiters += 1
      const value = await this.#wait(existing, signal)
      return { value: this.#cloneValue(value), status: 'shared' }
    }

    const controller = new AbortController()
    const flight: Flight<T> = {
      key,
      controller,
      promise: Promise.resolve(undefined as T),
      waiters: 1,
      settled: false,
      cancelled: false,
    }
    flight.promise = this.#runLoader(flight, loader)
    this.#inflight.set(key, flight)
    const value = await this.#wait(flight, signal)
    return { value: this.#cloneValue(value), status: 'miss' }
  }

  stats(): CacheStats {
    return {
      ...this.#cache.snapshot(),
      inFlight: this.#inflight.size,
      singleflightJoins: this.#singleflightJoins,
      loaderErrors: this.#loaderErrors,
    }
  }

  #runLoader(flight: Flight<T>, loader: (signal: AbortSignal) => Promise<T>): Promise<T> {
    return Promise.resolve()
      .then(() => loader(flight.controller.signal))
      .then(
        value => {
          this.#settle(flight)
          if (!flight.cancelled && !flight.controller.signal.aborted) {
            this.#cache.set(flight.key, value)
          }
          return value
        },
        error => {
          this.#settle(flight)
          this.#loaderErrors += 1
          throw error
        },
      )
      .finally(() => {
        this.#settle(flight)
      })
  }

  #wait(flight: Flight<T>, signal: AbortSignal): Promise<T> {
    if (signal.aborted) {
      this.#release(flight)
      return Promise.reject(signal.reason)
    }
    if (flight.controller.signal.aborted) {
      this.#release(flight)
      return Promise.reject(flight.controller.signal.reason)
    }
    return new Promise<T>((resolve, reject) => {
      let done = false
      const cleanup = (): void => {
        signal.removeEventListener('abort', onAbort)
        flight.controller.signal.removeEventListener('abort', onAbort)
      }
      const onAbort = (): void => {
        if (done) return
        done = true
        cleanup()
        const reason = flight.controller.signal.aborted ? flight.controller.signal.reason : signal.reason
        this.#release(flight)
        reject(reason)
      }
      signal.addEventListener('abort', onAbort, { once: true })
      flight.controller.signal.addEventListener('abort', onAbort, { once: true })
      flight.promise.then(
        value => {
          if (done) return
          done = true
          cleanup()
          resolve(value)
        },
        error => {
          if (done) return
          done = true
          cleanup()
          reject(error)
        },
      )
    })
  }

  #settle(flight: Flight<T>): void {
    flight.settled = true
    if (this.#inflight.get(flight.key) === flight) this.#inflight.delete(flight.key)
  }

  #release(flight: Flight<T>): void {
    if (flight.settled) return
    flight.waiters = Math.max(0, flight.waiters - 1)
    if (flight.waiters > 0) return
    flight.cancelled = true
    flight.controller.abort(new Error('singleflight aborted: no waiters remain'))
    if (this.#inflight.get(flight.key) === flight) this.#inflight.delete(flight.key)
  }

  #cloneValue(value: T): T {
    return this.#clone ? structuredClone(value) : value
  }
}
