export interface SitemapEntry {
  readonly url: string
  readonly lastmod?: string
}

export interface ParsedSitemap {
  readonly kind: 'index' | 'urlset'
  readonly entries: readonly SitemapEntry[]
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
}

function decodeCodePoint(value: number): string {
  try {
    return String.fromCodePoint(value)
  } catch {
    return '\uFFFD'
  }
}

export function decodeXmlEntities(value: string): string {
  return value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) => decodeCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_match, decimal: string) => decodeCodePoint(Number.parseInt(decimal, 10)))
    .replace(/&(amp|lt|gt|quot|apos);/g, (match, name: string) => NAMED_ENTITIES[name] ?? match)
}

function extractElement(block: string, name: string): string | undefined {
  const pattern = new RegExp(
    `<(?:[A-Za-z_][\\w.-]*:)?${name}\\b[^>]*>([\\s\\S]*?)<\\/(?:[A-Za-z_][\\w.-]*:)?${name}\\s*>`,
    'i',
  )
  const match = pattern.exec(block)
  return match?.[1]?.trim()
}

export function parseSitemap(xml: string, maxEntries: number): ParsedSitemap | undefined {
  const source = xml.replace(/^\uFEFF/, '').trim()
  if (source.length === 0) return undefined

  const root = /<(?:[A-Za-z_][\w.-]*:)?(urlset|sitemapindex)\b/i.exec(source)
  if (root === null) return undefined
  const kind = root[1]?.toLowerCase() === 'sitemapindex' ? 'index' : 'urlset'
  const closingRoot = new RegExp(`<\\/(?:[A-Za-z_][\\w.-]*:)?${kind === 'index' ? 'sitemapindex' : 'urlset'}\\s*>`, 'i')
  if (!closingRoot.test(source)) return undefined

  const entryName = kind === 'index' ? 'sitemap' : 'url'
  const entryPattern = new RegExp(
    `<(?:[A-Za-z_][\\w.-]*:)?${entryName}\\b[^>]*>([\\s\\S]*?)<\\/(?:[A-Za-z_][\\w.-]*:)?${entryName}\\s*>`,
    'gi',
  )
  const entries: SitemapEntry[] = []
  let match: RegExpExecArray | null
  while ((match = entryPattern.exec(source)) !== null) {
    const rawUrl = extractElement(match[1] ?? '', 'loc')
    if (rawUrl === undefined) continue
    const url = decodeXmlEntities(rawUrl).trim()
    if (url.length === 0) continue
    const rawLastmod = extractElement(match[1] ?? '', 'lastmod')
    const lastmod = rawLastmod === undefined ? undefined : decodeXmlEntities(rawLastmod).trim()
    entries.push(lastmod === undefined || lastmod.length === 0 ? { url } : { url, lastmod })
    if (entries.length >= maxEntries) break
  }
  return { kind, entries }
}
