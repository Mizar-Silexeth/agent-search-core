import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'

export type AddressClass =
  | 'public'
  | 'loopback'
  | 'private'
  | 'link-local'
  | 'multicast'
  | 'metadata'
  | 'reserved'
  | 'unknown'

export interface SiteNetworkPolicyOptions {
  readonly allowInsecureLocalhost: boolean
}

export class SiteNetworkPolicyError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SiteNetworkPolicyError'
  }
}

function parseIpv4(value: string): readonly [number, number, number, number] | undefined {
  const parts = value.split('.')
  if (parts.length !== 4) return undefined
  const numbers: number[] = []
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return undefined
    const number = Number(part)
    if (number > 255) return undefined
    numbers.push(number)
  }
  const a = numbers[0]
  const b = numbers[1]
  const c = numbers[2]
  const d = numbers[3]
  if (a === undefined || b === undefined || c === undefined || d === undefined) return undefined
  return [a, b, c, d]
}

function parseIpv6(value: string): readonly number[] | undefined {
  let source = value.toLowerCase()
  const zone = source.indexOf('%')
  if (zone !== -1) source = source.slice(0, zone)

  if (source.includes('.')) {
    const lastColon = source.lastIndexOf(':')
    if (lastColon === -1) return undefined
    const ipv4 = parseIpv4(source.slice(lastColon + 1))
    if (ipv4 === undefined) return undefined
    const high = ((ipv4[0] << 8) | ipv4[1]).toString(16)
    const low = ((ipv4[2] << 8) | ipv4[3]).toString(16)
    source = `${source.slice(0, lastColon + 1)}${high}:${low}`
  }

  const compression = source.indexOf('::')
  if (compression !== -1) {
    if (source.indexOf('::', compression + 2) !== -1) return undefined
    const left = source.slice(0, compression)
    const right = source.slice(compression + 2)
    const leftGroups = left.length === 0 ? [] : left.split(':')
    const rightGroups = right.length === 0 ? [] : right.split(':')
    const missing = 8 - leftGroups.length - rightGroups.length
    if (missing < 1) return undefined
    const groups = [...leftGroups, ...Array.from({ length: missing }, () => '0'), ...rightGroups]
    return parseIpv6Groups(groups)
  }

  return parseIpv6Groups(source.split(':'))
}

function parseIpv6Groups(values: readonly string[]): readonly number[] | undefined {
  if (values.length !== 8) return undefined
  const groups: number[] = []
  for (const value of values) {
    if (!/^[0-9a-f]{1,4}$/.test(value)) return undefined
    groups.push(Number.parseInt(value, 16))
  }
  return groups
}

function classifyIpv4(value: string): AddressClass {
  const parts = parseIpv4(value)
  if (parts === undefined) return 'unknown'
  const [a, b, c, d] = parts

  if (a === 0) return 'reserved'
  if (a === 127) return 'loopback'
  if (a === 10) return 'private'
  if (a === 100 && b >= 64 && b <= 127) return 'private'
  if (a === 169 && b === 254) {
    return c === 169 && d === 254 ? 'metadata' : 'link-local'
  }
  if (a === 172 && b >= 16 && b <= 31) return 'private'
  if (a === 192 && b === 168) return 'private'
  if (a === 192 && b === 0 && c === 0) {
    return d === 192 ? 'metadata' : 'reserved'
  }
  if (a === 192 && b === 0 && c === 2) return 'reserved'
  if (a === 192 && b === 88 && c === 99) return 'reserved'
  if (a === 198 && (b === 18 || b === 19)) return 'reserved'
  if (a === 198 && b === 51 && c === 100) return 'reserved'
  if (a === 203 && b === 0 && c === 113) return 'reserved'
  if (a >= 224 && a <= 239) return 'multicast'
  if (a >= 240) return 'reserved'

  if (value === '100.100.100.200' || value === '168.63.129.16') return 'metadata'
  return 'public'
}

function classifyIpv6(value: string): AddressClass {
  const groups = parseIpv6(value)
  if (groups === undefined) return 'unknown'
  const g0 = groups[0]
  const g1 = groups[1]
  const g2 = groups[2]
  const g3 = groups[3]
  const g4 = groups[4]
  const g5 = groups[5]
  const g6 = groups[6]
  const g7 = groups[7]
  if (
    g0 === undefined || g1 === undefined || g2 === undefined || g3 === undefined
    || g4 === undefined || g5 === undefined || g6 === undefined || g7 === undefined
  ) {
    return 'unknown'
  }

  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && g7 === 0) {
    return 'reserved'
  }
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0 && g6 === 0 && g7 === 1) {
    return 'loopback'
  }
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    return classifyIpv4(`${g6 >> 8}.${g6 & 255}.${g7 >> 8}.${g7 & 255}`)
  }
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return 'reserved'
  }
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return classifyIpv4(`${g6 >> 8}.${g6 & 255}.${g7 >> 8}.${g7 & 255}`)
  }
  if (g0 === 0x64 && g1 === 0xff9b && g2 === 1) return 'reserved'
  if ((g0 & 0xfe00) === 0xfc00) return 'private'
  if ((g0 & 0xffc0) === 0xfe80) return 'link-local'
  if ((g0 & 0xffff) === 0xfec0) return 'reserved'
  if ((g0 & 0xff00) === 0xff00) return 'multicast'
  if (g0 === 0x100) return 'reserved'
  if (g0 === 0x2001 && (g1 === 0 || g1 === 2 || g1 === 0x10 || g1 === 0x20 || g1 === 0xdb8)) {
    return 'reserved'
  }
  if (g0 === 0x2002) return 'reserved'
  if (g0 === 0x3fff && (g1 & 0xf000) === 0) return 'reserved'
  if (g0 === 0x5f00) return 'reserved'
  if ((g0 & 0xe000) === 0x2000) return 'public'
  return 'reserved'
}

export function classifyIpAddress(value: string): AddressClass {
  const family = isIP(value)
  if (family === 4) return classifyIpv4(value)
  if (family === 6) return classifyIpv6(value)
  return 'unknown'
}

function normalizeHostname(hostname: string): string {
  const unbracketed = hostname.startsWith('[') && hostname.endsWith(']')
    ? hostname.slice(1, -1)
    : hostname
  return unbracketed.toLowerCase().replace(/\.$/, '')
}

function isLocalhostName(hostname: string): boolean {
  return hostname === 'localhost' || hostname.endsWith('.localhost')
}

export function isLoopbackHostname(hostname: string): boolean {
  const normalized = normalizeHostname(hostname)
  if (isLocalhostName(normalized)) return true
  return classifyIpAddress(normalized) === 'loopback'
}

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error ? signal.reason : new Error('The operation was aborted')
}

async function resolveHostname(hostname: string, signal: AbortSignal): Promise<readonly string[]> {
  if (signal.aborted) throw abortError(signal)
  if (isIP(hostname) !== 0) return [hostname]

  let onAbort: (() => void) | undefined
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => reject(abortError(signal))
    signal.addEventListener('abort', onAbort, { once: true })
  })

  try {
    const resolved = Promise.resolve().then(() => lookup(hostname, { all: true, verbatim: true }))
    const records = await Promise.race([
      resolved.then(values => values.map(record => record.address)),
      aborted,
    ])
    if (signal.aborted) throw abortError(signal)
    return records
  } finally {
    if (onAbort !== undefined) signal.removeEventListener('abort', onAbort)
  }
}

export async function assertUrlNetworkPolicy(
  url: URL,
  options: SiteNetworkPolicyOptions,
  signal: AbortSignal,
): Promise<void> {
  const hostname = normalizeHostname(url.hostname)
  const addresses = await resolveHostname(hostname, signal)
  if (addresses.length === 0) {
    throw new SiteNetworkPolicyError(`DNS resolution returned no addresses for ${hostname}`)
  }

  const classes = isLocalhostName(hostname)
    ? addresses.map(() => 'loopback' as const)
    : addresses.map(classifyIpAddress)
  const allLoopback = classes.every(value => value === 'loopback')
  const allPublic = classes.every(value => value === 'public')
  const localhostAllowed = options.allowInsecureLocalhost && allLoopback

  if (!allPublic && !localhostAllowed) {
    const details = addresses.map((address, index) => `${address} (${classes[index] ?? 'unknown'})`).join(', ')
    throw new SiteNetworkPolicyError(`Blocked non-public address for ${hostname}: ${details}`)
  }
  if (url.protocol === 'http:' && !localhostAllowed) {
    throw new SiteNetworkPolicyError(`HTTP is allowed only for explicit localhost tests: ${url.toString()}`)
  }
}
