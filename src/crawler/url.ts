const TRACKING_PARAMS = new Set([
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
  'fbclid', 'gclid', 'mc_cid', 'mc_eid', 'ref', 'source',
])

export function parseHttpUrl(value: string, base?: string): URL | undefined {
  try {
    const url = new URL(value, base)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
    if (url.username !== '' || url.password !== '') return undefined
    url.hash = ''
    return url
  } catch {
    return undefined
  }
}

export function canonicalHttpUrl(value: string, base?: string): string | undefined {
  const url = parseHttpUrl(value, base)
  if (url === undefined) return undefined
  for (const key of [...url.searchParams.keys()]) {
    if (TRACKING_PARAMS.has(key.toLowerCase())) url.searchParams.delete(key)
  }
  url.hostname = url.hostname.toLowerCase()
  return url.toString()
}

export function hostKey(url: URL): string {
  return url.host.toLowerCase()
}

export function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value)
  } catch {
    return value
  }
}

export function titleFromUrl(url: URL): string {
  const segments = url.pathname.split('/').filter(segment => segment.length > 0)
  const last = segments.at(-1) ?? url.hostname
  const cleaned = safeDecode(last)
    .replace(/\.(?:html?|php|aspx?)$/i, '')
    .replace(/[-_]+/g, ' ')
    .trim()
  if (cleaned.length === 0) return url.hostname
  return cleaned.replace(/(^|\s)(\p{L})/gu, (_match, prefix: string, letter: string) => `${prefix}${letter.toLocaleUpperCase()}`)
}
