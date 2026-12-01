import { createHash } from 'node:crypto'
import type { SearchQuery } from '../types.js'

export function hashCacheKey(value: unknown): string {
  return createHash('sha256').update(canonicalStringify(value), 'utf8').digest('hex')
}

export function normalizeCacheQuery(query: SearchQuery): Readonly<Record<string, unknown>> {
  return {
    text: query.text.trim().replace(/\s+/g, ' '),
    kinds: query.kinds === undefined ? undefined : [...query.kinds].sort(),
    filters: query.filters,
    limit: query.limit,
    locale: query.locale,
  }
}

export function canonicalStringify(value: unknown): string {
  const seen = new WeakSet<object>()
  return serialize(value)

  function serialize(input: unknown): string {
    if (input === null) return 'null'
    if (input === undefined) return 'undefined'
    if (typeof input === 'string') return JSON.stringify(input)
    if (typeof input === 'boolean') return input ? 'true' : 'false'
    if (typeof input === 'number') return Number.isFinite(input) ? String(input) : `number:${String(input)}`
    if (typeof input === 'bigint') return `bigint:${input.toString()}`
    if (typeof input === 'symbol') return `symbol:${String(input)}`
    if (typeof input === 'function') return `function:${Function.prototype.toString.call(input)}`
    if (input instanceof Date) return `date:${input.toISOString()}`
    if (input instanceof URL) return `url:${input.href}`
    if (ArrayBuffer.isView(input)) {
      const bytes = Buffer.from(input.buffer, input.byteOffset, input.byteLength)
      return `bytes:${bytes.toString('base64')}`
    }
    if (input instanceof ArrayBuffer) {
      return `bytes:${Buffer.from(input).toString('base64')}`
    }
    if (typeof input !== 'object') return String(input)
    if (seen.has(input)) throw new TypeError('cache key material must not contain circular references')
    seen.add(input)
    try {
      if (Array.isArray(input)) return `[${input.map(serialize).join(',')}]`
      if (input instanceof Map) {
        const entries = [...input.entries()]
          .map(([key, item]) => `${serialize(key)}=>${serialize(item)}`)
          .sort()
        return `map:{${entries.join(',')}}`
      }
      if (input instanceof Set) {
        const entries = [...input.values()].map(serialize).sort()
        return `set:{${entries.join(',')}}`
      }
      const record = input as Record<string, unknown>
      const keys = Object.keys(record).sort()
      return `{${keys.map(key => `${JSON.stringify(key)}:${serialize(record[key])}`).join(',')}}`
    } finally {
      seen.delete(input)
    }
  }
}
