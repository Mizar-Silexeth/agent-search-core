export interface SitemapEntry {
  readonly url: string
  readonly lastmod?: string
}

export interface ParsedSitemap {
  readonly kind: 'index' | 'urlset'
  readonly entries: readonly SitemapEntry[]
  readonly truncated: boolean
}

type XmlToken =
  | { readonly type: 'start'; readonly name: string; readonly selfClosing: boolean }
  | { readonly type: 'end'; readonly name: string }
  | { readonly type: 'text'; readonly value: string; readonly decode: boolean }

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
}

function localName(name: string): string {
  const colon = name.indexOf(':')
  return colon === -1 ? name : name.slice(colon + 1)
}

function findTagEnd(source: string, start: number): number {
  let quote = ''
  for (let index = start + 1; index < source.length; index += 1) {
    const char = source[index]
    if (quote !== '') {
      if (char === quote) quote = ''
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      continue
    }
    if (char === '>') return index
  }
  return -1
}

function parseStartTag(raw: string): XmlToken | undefined {
  const match = /^<\s*([^\s/>]+)/.exec(raw)
  const name = match?.[1]
  if (name === undefined || name.startsWith('!') || name.startsWith('?')) return undefined
  return {
    type: 'start',
    name: localName(name),
    selfClosing: /\/\s*>$/.test(raw),
  }
}

function parseEndTag(raw: string): XmlToken | undefined {
  const match = /^<\/\s*([^\s>]+)\s*>$/.exec(raw)
  const name = match?.[1]
  if (name === undefined) return undefined
  return { type: 'end', name: localName(name) }
}

function tokenizeXml(source: string): XmlToken[] | undefined {
  const tokens: XmlToken[] = []
  let index = 0
  while (index < source.length) {
    if (source[index] !== '<') {
      const next = source.indexOf('<', index)
      const end = next === -1 ? source.length : next
      tokens.push({ type: 'text', value: source.slice(index, end), decode: true })
      index = end
      continue
    }

    if (source.startsWith('<!--', index)) {
      const end = source.indexOf('-->', index + 4)
      if (end === -1) return undefined
      index = end + 3
      continue
    }
    if (source.startsWith('<![CDATA[', index)) {
      const end = source.indexOf(']]>', index + 9)
      if (end === -1) return undefined
      tokens.push({ type: 'text', value: source.slice(index + 9, end), decode: false })
      index = end + 3
      continue
    }
    if (source.startsWith('<?', index)) {
      const end = source.indexOf('?>', index + 2)
      if (end === -1) return undefined
      index = end + 2
      continue
    }
    if (source.startsWith('<!', index)) return undefined

    const end = findTagEnd(source, index)
    if (end === -1) return undefined
    const raw = source.slice(index, end + 1)
    const token = raw.startsWith('</') ? parseEndTag(raw) : parseStartTag(raw)
    if (token === undefined) return undefined
    tokens.push(token)
    index = end + 1
  }
  return tokens
}

function decodeCodePoint(value: number): string | undefined {
  if (!Number.isFinite(value) || value < 0 || value > 0x10ffff || (value >= 0xd800 && value <= 0xdfff)) {
    return undefined
  }
  try {
    return String.fromCodePoint(value)
  } catch {
    return undefined
  }
}

export function decodeXmlEntities(value: string): string | undefined {
  if (/&(?!amp;|lt;|gt;|quot;|apos;|#\d+;|#x[0-9a-f]+;)/i.test(value)) return undefined
  let invalid = false
  const decoded = value
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) => decodeCodePoint(Number.parseInt(hex, 16)) ?? (invalid = true, '\uFFFD'))
    .replace(/&#(\d+);/g, (_match, decimal: string) => decodeCodePoint(Number.parseInt(decimal, 10)) ?? (invalid = true, '\uFFFD'))
    .replace(/&(amp|lt|gt|quot|apos);/g, (_match, name: string) => NAMED_ENTITIES[name] ?? '')
  return invalid ? undefined : decoded
}

interface PendingEntry {
  loc: string
  lastmod: string
}

export function parseSitemap(xml: string, maxEntries: number): ParsedSitemap | undefined {
  const source = xml.replace(/^\uFEFF/, '').trim()
  if (source.length === 0) return undefined
  const tokens = tokenizeXml(source)
  if (tokens === undefined) return undefined

  let rootName: string | undefined
  let rootClosed = false
  const stack: string[] = []
  const entries: SitemapEntry[] = []
  let truncated = false
  let pending: PendingEntry | undefined
  let field: 'loc' | 'lastmod' | undefined

  const finishEntry = (): void => {
    if (pending === undefined) return
    const url = pending.loc.trim()
    if (url.length > 0) {
      if (entries.length >= maxEntries) truncated = true
      else {
        const lastmod = pending.lastmod.trim()
        entries.push(lastmod.length === 0 ? { url } : { url, lastmod })
      }
    }
    pending = undefined
    field = undefined
  }

  for (const token of tokens) {
    if (token.type === 'start') {
      if (stack.length === 0) {
        if (rootName !== undefined || rootClosed) return undefined
        rootName = token.name
        if (rootName !== 'urlset' && rootName !== 'sitemapindex') return undefined
        if (token.selfClosing) rootClosed = true
        else stack.push(token.name)
        continue
      }

      const entryName = rootName === 'sitemapindex' ? 'sitemap' : 'url'
      if (token.selfClosing) continue
      stack.push(token.name)
      if (stack.length === 2 && token.name === entryName) {
        finishEntry()
        pending = { loc: '', lastmod: '' }
      } else if (pending !== undefined && (token.name === 'loc' || token.name === 'lastmod')) {
        field = token.name
      }
      continue
    }

    if (token.type === 'end') {
      if (stack.length === 0 || stack.at(-1) !== token.name) return undefined
      if (pending !== undefined && token.name === field) field = undefined
      const entryName = rootName === 'sitemapindex' ? 'sitemap' : 'url'
      if (stack.length === 2 && token.name === entryName) finishEntry()
      stack.pop()
      if (stack.length === 0) rootClosed = true
      continue
    }

    if (stack.length === 0) {
      if (token.value.trim().length > 0) return undefined
      continue
    }
    if (pending !== undefined && field !== undefined) {
      const value = token.decode ? decodeXmlEntities(token.value) : token.value
      if (value === undefined) return undefined
      if (field === 'loc') pending.loc += value
      else pending.lastmod += value
    }
  }

  if (rootName === undefined || !rootClosed || stack.length !== 0) return undefined
  finishEntry()
  return {
    kind: rootName === 'sitemapindex' ? 'index' : 'urlset',
    entries,
    truncated,
  }
}
