import {
  XmlParseError,
  parseXml,
  xmlAttribute,
  xmlChildren,
  xmlFirstChild,
  xmlLocalName,
  xmlText,
  type XmlElement,
} from './xml.js'

export type FeedFormat = 'rss2' | 'atom'

export interface NormalizedFeedItem {
  readonly title: string
  readonly url?: string
  readonly snippet: string
  readonly content?: string
  readonly publishedAt?: string
  readonly author?: string
  readonly guid?: string
  readonly categories: readonly string[]
}

export interface NormalizedFeed {
  readonly format: FeedFormat
  readonly title?: string
  readonly items: readonly NormalizedFeedItem[]
  readonly warnings: readonly string[]
}

export class FeedParseError extends Error {
  readonly code: 'malformed_xml' | 'unsupported_feed'

  constructor(code: 'malformed_xml' | 'unsupported_feed', message: string) {
    super(message)
    this.name = 'FeedParseError'
    this.code = code
  }
}

function normalizeText(value: string | undefined, stripMarkup = false): string {
  if (value === undefined) return ''
  const withoutMarkup = stripMarkup ? value.replace(/<[^>]*>/g, ' ') : value
  return withoutMarkup.replace(/\s+/g, ' ').trim()
}

function truncate(value: string, maximum: number): string {
  return value.length <= maximum ? value : `${value.slice(0, Math.max(0, maximum - 1))}…`
}

function httpUrl(value: string | undefined, baseUrl: string): string | undefined {
  if (value === undefined || value.trim() === '') return undefined
  try {
    const url = new URL(value.trim(), baseUrl)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
    url.hash = ''
    return url.toString()
  } catch {
    return undefined
  }
}

function isoDate(value: string | undefined): string | undefined {
  if (value === undefined || value.trim() === '') return undefined
  const milliseconds = Date.parse(value.trim())
  return Number.isFinite(milliseconds) ? new Date(milliseconds).toISOString() : undefined
}

function childText(element: XmlElement, names: readonly string[], stripMarkup = false): string | undefined {
  for (const name of names) {
    const child = xmlFirstChild(element, name)
    if (child !== undefined) {
      const text = normalizeText(xmlText(child), stripMarkup)
      if (text !== '') return text
    }
  }
  return undefined
}

function directText(element: XmlElement, stripMarkup = false): string {
  return normalizeText(xmlText(element), stripMarkup)
}

function atomAuthor(entry: XmlElement): string | undefined {
  const author = xmlFirstChild(entry, 'author')
  if (author === undefined) return undefined
  const parts = [childText(author, ['name'], true), childText(author, ['email'], true)]
    .filter((part): part is string => part !== undefined && part !== '')
  if (parts.length > 0) return parts.join(' ')
  const fallback = directText(author, true)
  return fallback === '' ? undefined : fallback
}

function rssItemUrl(item: XmlElement, feedUrl: string): string | undefined {
  const link = childText(item, ['link'])
  const direct = httpUrl(link, feedUrl)
  if (direct !== undefined) return direct
  const guid = childText(item, ['guid'])
  return httpUrl(guid, feedUrl)
}

function atomItemUrl(item: XmlElement, feedUrl: string): string | undefined {
  const links = xmlChildren(item, 'link')
  const alternate = links.find((link) => {
    const rel = xmlAttribute(link, 'rel')
    return rel === undefined || rel === 'alternate'
  })
  for (const link of [alternate, ...links]) {
    if (link === undefined) continue
    const href = httpUrl(xmlAttribute(link, 'href'), feedUrl)
    if (href !== undefined) return href
  }
  return httpUrl(childText(item, ['id']), feedUrl)
}

function rssBody(item: XmlElement): { snippet: string; content?: string } {
  const body = childText(item, ['description', 'encoded', 'summary'], true)
    ?? childText(item, ['content'], true)
  if (body === undefined) return { snippet: '' }
  return { snippet: truncate(body, 800), content: body }
}

function atomBody(entry: XmlElement): { snippet: string; content?: string } {
  const body = childText(entry, ['summary', 'content'], true)
  if (body === undefined) return { snippet: '' }
  return { snippet: truncate(body, 800), content: body }
}

function rssCategories(item: XmlElement): string[] {
  return xmlChildren(item, 'category')
    .map((category) => directText(category))
    .filter((category) => category !== '')
}

function atomCategories(entry: XmlElement): string[] {
  return xmlChildren(entry, 'category')
    .map((category) => normalizeText(xmlAttribute(category, 'term') ?? xmlText(category)))
    .filter((category) => category !== '')
}

function parseRss(root: XmlElement, feedUrl: string): NormalizedFeed {
  const version = xmlAttribute(root, 'version')
  if (version !== undefined && !version.startsWith('2')) {
    throw new FeedParseError('unsupported_feed', `Only RSS 2.0 is supported; received RSS ${version}`)
  }
  const channel = xmlFirstChild(root, 'channel')
  if (channel === undefined) throw new FeedParseError('malformed_xml', 'RSS feed has no channel element')
  const warnings: string[] = []
  const items: NormalizedFeedItem[] = []

  for (const item of xmlChildren(channel, 'item')) {
    const title = childText(item, ['title'], true)
    const url = rssItemUrl(item, feedUrl)
    if (title === undefined) {
      warnings.push('Skipped RSS item without a title')
      continue
    }
    if (url === undefined) warnings.push(`Skipped RSS item without a valid URL: ${title}`)
    const body = rssBody(item)
    const publishedAt = isoDate(childText(item, ['pubDate', 'date', 'published', 'updated']))
    const author = childText(item, ['author', 'creator'], true)
    const guid = childText(item, ['guid'])
    const categories = rssCategories(item)
    items.push({
      title,
      ...(url === undefined ? {} : { url }),
      snippet: body.snippet === '' ? title : body.snippet,
      ...(body.content === undefined ? {} : { content: body.content }),
      ...(publishedAt === undefined ? {} : { publishedAt }),
      ...(author === undefined ? {} : { author }),
      ...(guid === undefined ? {} : { guid }),
      categories,
    })
  }

  const title = childText(channel, ['title'], true)
  return {
    format: 'rss2',
    ...(title === undefined ? {} : { title }),
    items,
    warnings,
  }
}

function parseAtom(root: XmlElement, feedUrl: string): NormalizedFeed {
  const warnings: string[] = []
  const items: NormalizedFeedItem[] = []

  for (const entry of xmlChildren(root, 'entry')) {
    const title = childText(entry, ['title'], true)
    const url = atomItemUrl(entry, feedUrl)
    if (title === undefined) {
      warnings.push('Skipped Atom entry without a title')
      continue
    }
    if (url === undefined) warnings.push(`Skipped Atom entry without a valid URL: ${title}`)
    const body = atomBody(entry)
    const publishedAt = isoDate(childText(entry, ['published', 'updated', 'date']))
    const author = atomAuthor(entry)
    const guid = childText(entry, ['id'])
    const categories = atomCategories(entry)
    items.push({
      title,
      ...(url === undefined ? {} : { url }),
      snippet: body.snippet === '' ? title : body.snippet,
      ...(body.content === undefined ? {} : { content: body.content }),
      ...(publishedAt === undefined ? {} : { publishedAt }),
      ...(author === undefined ? {} : { author }),
      ...(guid === undefined ? {} : { guid }),
      categories,
    })
  }

  const title = childText(root, ['title'], true)
  return {
    format: 'atom',
    ...(title === undefined ? {} : { title }),
    items,
    warnings,
  }
}

export function parseFeed(xml: string, feedUrl: string): NormalizedFeed {
  let root: XmlElement
  try {
    root = parseXml(xml)
  } catch (error) {
    if (error instanceof XmlParseError) throw new FeedParseError('malformed_xml', error.message)
    throw error
  }

  const rootName = xmlLocalName(root.name)
  if (rootName === 'rss') return parseRss(root, feedUrl)
  if (rootName === 'feed') return parseAtom(root, feedUrl)
  throw new FeedParseError('unsupported_feed', `Unsupported feed root <${root.name}>`)
}
