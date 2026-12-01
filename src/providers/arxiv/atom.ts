/** Minimal, strict Atom/XML parsing for the arXiv API. No third-party dependencies. */

export interface ArxivEntry {
  readonly arxivId: string
  readonly title: string
  readonly abstract: string
  readonly authors: readonly string[]
  readonly publishedAt?: string
  readonly updatedAt?: string
  readonly categories: readonly string[]
  readonly primaryCategory?: string
  readonly absUrl: string
  readonly pdfUrl: string
  readonly doi?: string
  readonly journalRef?: string
  readonly comment?: string
}

export interface ArxivFeed {
  readonly entries: readonly ArxivEntry[]
  readonly totalResults?: number
  readonly skippedEntries: number
}

interface XmlNode {
  readonly name: string
  readonly localName: string
  readonly attributes: Readonly<Record<string, string>>
  readonly children: XmlNode[]
  text: string
}

const MAX_XML_DEPTH = 128
const MAX_XML_NODES = 100_000
const NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_.:-]*$/

export function parseArxivAtom(xml: string): ArxivFeed {
  const root = parseXml(xml)
  if (root === undefined || root.localName !== 'feed') {
    throw new Error('arXiv response is not an Atom feed')
  }

  const totalText = childText(root, 'totalResults')
  const totalResults = totalText === undefined ? undefined : parseNonNegativeInteger(totalText)
  const entryNodes = childElements(root, 'entry')
  const entries: ArxivEntry[] = []
  let skippedEntries = 0

  for (const node of entryNodes) {
    const entry = parseEntry(node)
    if (entry === undefined) skippedEntries += 1
    else entries.push(entry)
  }

  return {
    entries,
    skippedEntries,
    ...(totalResults === undefined ? {} : { totalResults }),
  }
}

function parseEntry(node: XmlNode): ArxivEntry | undefined {
  const rawId = childText(node, 'id')
  const title = childText(node, 'title')
  if (rawId === undefined || title === undefined || title.length === 0) return undefined

  const arxivId = canonicalArxivId(rawId)
  if (arxivId === undefined) return undefined

  const authors = childElements(node, 'author')
    .map(author => childText(author, 'name'))
    .filter((name): name is string => name !== undefined && name.length > 0)

  const categories: string[] = []
  const seenCategories = new Set<string>()
  for (const category of childElements(node, 'category')) {
    const term = attribute(category, 'term')
    if (term === undefined || term.length === 0 || seenCategories.has(term)) continue
    seenCategories.add(term)
    categories.push(term)
  }

  let absUrl: string | undefined
  let pdfUrl: string | undefined
  for (const link of childElements(node, 'link')) {
    const href = attribute(link, 'href')
    if (href === undefined || !isHttpUrl(href)) continue
    const rel = attribute(link, 'rel')?.toLowerCase()
    const type = attribute(link, 'type')?.toLowerCase()
    const linkTitle = attribute(link, 'title')?.toLowerCase()
    if (absUrl === undefined && (rel === 'alternate' || /\/abs\//i.test(href))) absUrl = href
    if (pdfUrl === undefined && (type === 'application/pdf' || linkTitle === 'pdf' || /\/pdf\//i.test(href))) {
      pdfUrl = href
    }
  }

  const publishedAt = normalizeDate(childText(node, 'published'))
  const updatedAt = normalizeDate(childText(node, 'updated'))
  const primaryCategory = nonEmpty(attribute(childElements(node, 'primary_category')[0] ?? emptyNode(), 'term'))
  const doi = nonEmpty(childText(node, 'doi'))
  const journalRef = nonEmpty(childText(node, 'journal_ref'))
  const comment = nonEmpty(childText(node, 'comment'))

  return {
    arxivId,
    title,
    abstract: childText(node, 'summary') ?? '',
    authors,
    categories,
    absUrl: absUrl ?? `https://arxiv.org/abs/${arxivId}`,
    pdfUrl: pdfUrl ?? `https://arxiv.org/pdf/${arxivId}`,
    ...(publishedAt === undefined ? {} : { publishedAt }),
    ...(updatedAt === undefined ? {} : { updatedAt }),
    ...(primaryCategory === undefined ? {} : { primaryCategory }),
    ...(doi === undefined ? {} : { doi }),
    ...(journalRef === undefined ? {} : { journalRef }),
    ...(comment === undefined ? {} : { comment }),
  }
}

function emptyNode(): XmlNode {
  return { name: '', localName: '', attributes: {}, children: [], text: '' }
}

export function canonicalArxivId(value: string): string | undefined {
  let candidate = value.trim()
  if (candidate.length === 0) return undefined

  if (/^https?:\/\//i.test(candidate)) {
    try {
      candidate = new URL(candidate).pathname
    } catch {
      return undefined
    }
  }

  candidate = candidate.replace(/^arxiv:/i, '').replace(/^\/+|\/+$/g, '')
  const match = /(?:^|\/)([0-9]{4}\.[0-9]{4,5}(?:v[0-9]+)?|[a-z-]+(?:\.[a-z]{2})?\/[0-9]{7}(?:v[0-9]+)?)$/i.exec(candidate)
  const id = match?.[1]
  if (id === undefined) return undefined
  return id.replace(/v[0-9]+$/i, '')
}

function parseXml(xml: string): XmlNode | undefined {
  const source = xml.replace(/^\uFEFF/, '')
  let index = 0
  let nodeCount = 0
  const stack: XmlNode[] = []
  let root: XmlNode | undefined

  while (index < source.length) {
    const nextTag = source.indexOf('<', index)
    if (nextTag === -1) {
      appendText(stack, source.slice(index))
      index = source.length
      break
    }

    if (nextTag > index) appendText(stack, source.slice(index, nextTag))
    index = nextTag

    if (source.startsWith('<!--', index)) {
      const end = source.indexOf('-->', index + 4)
      if (end === -1) throw new Error('unterminated XML comment')
      index = end + 3
      continue
    }

    if (source.startsWith('<![CDATA[', index)) {
      const end = source.indexOf(']]>', index + 9)
      if (end === -1) throw new Error('unterminated CDATA section')
      appendText(stack, source.slice(index + 9, end))
      index = end + 3
      continue
    }

    if (source.startsWith('<?', index)) {
      const end = source.indexOf('?>', index + 2)
      if (end === -1) throw new Error('unterminated XML processing instruction')
      index = end + 2
      continue
    }

    if (source.startsWith('<!', index)) {
      throw new Error('DTD and declarations are not allowed in arXiv Atom responses')
    }

    if (source.startsWith('</', index)) {
      index = parseEndTag(source, index, stack)
      continue
    }

    index = parseStartTag(source, index, stack, node => {
      nodeCount += 1
      if (nodeCount > MAX_XML_NODES) throw new Error('arXiv Atom response contains too many XML nodes')
      if (stack.length >= MAX_XML_DEPTH) throw new Error('arXiv Atom response is nested too deeply')
      const parent = stack[stack.length - 1]
      if (parent === undefined) {
        if (root !== undefined) throw new Error('arXiv Atom response has multiple root elements')
        root = node
      } else {
        parent.children.push(node)
      }
      return node
    }, node => {
      stack.push(node)
    })
  }

  if (stack.length > 0) throw new Error('unclosed XML element')
  return root
}

function parseStartTag(
  source: string,
  start: number,
  _stack: XmlNode[],
  attach: (node: XmlNode) => XmlNode,
  push: (node: XmlNode) => void,
): number {
  let index = start + 1
  const name = readName(source, index)
  if (name === undefined) throw new Error('invalid XML start tag')
  index = name.end

  const attributes: Record<string, string> = {}
  let selfClosing = false
  while (index < source.length) {
    while (index < source.length && /\s/.test(source[index] ?? '')) index += 1
    if (source.startsWith('/>', index)) {
      selfClosing = true
      index += 2
      break
    }
    if (source[index] === '>') {
      index += 1
      break
    }

    const attributeName = readName(source, index)
    if (attributeName === undefined) throw new Error('invalid XML attribute')
    index = attributeName.end
    while (index < source.length && /\s/.test(source[index] ?? '')) index += 1
    if (source[index] !== '=') throw new Error('XML attribute is missing =')
    index += 1
    while (index < source.length && /\s/.test(source[index] ?? '')) index += 1
    const quote = source[index]
    if (quote !== '"' && quote !== "'") throw new Error('XML attribute must be quoted')
    index += 1
    const valueEnd = source.indexOf(quote, index)
    if (valueEnd === -1) throw new Error('unterminated XML attribute')
    const value = decodeEntities(source.slice(index, valueEnd))
    attributes[attributeName.name] = value
    index = valueEnd + 1
  }

  if (index > source.length) throw new Error('unterminated XML start tag')
  const node = attach({
    name: name.name,
    localName: localName(name.name),
    attributes,
    children: [],
    text: '',
  })
  if (!selfClosing) push(node)
  return index
}

function parseEndTag(source: string, start: number, stack: XmlNode[]): number {
  let index = start + 2
  const name = readName(source, index)
  if (name === undefined) throw new Error('invalid XML end tag')
  index = name.end
  while (index < source.length && /\s/.test(source[index] ?? '')) index += 1
  if (source[index] !== '>') throw new Error('unterminated XML end tag')
  index += 1

  const current = stack.pop()
  if (current === undefined || current.name !== name.name) {
    throw new Error(`mismatched XML end tag: ${name.name}`)
  }
  return index
}

function readName(source: string, start: number): { name: string; end: number } | undefined {
  let index = start
  while (index < source.length) {
    const char = source[index]
    if (char === undefined || /[\s=/>]/.test(char)) break
    index += 1
  }
  if (index === start) return undefined
  const name = source.slice(start, index)
  if (!NAME_PATTERN.test(name)) throw new Error(`invalid XML name: ${name}`)
  return { name, end: index }
}

function appendText(stack: readonly XmlNode[], value: string): void {
  if (value.trim().length === 0) return
  const current = stack[stack.length - 1]
  if (current === undefined) throw new Error('unexpected text outside XML root')
  current.text += decodeEntities(value)
}

function childElements(node: XmlNode, localName: string): XmlNode[] {
  return node.children.filter(child => child.localName === localName)
}

function childText(node: XmlNode, localName: string): string | undefined {
  const child = childElements(node, localName)[0]
  if (child === undefined) return undefined
  const text = normalizeWhitespace(child.text)
  return text.length === 0 ? undefined : text
}

function attribute(node: XmlNode, wanted: string): string | undefined {
  for (const [name, value] of Object.entries(node.attributes)) {
    if (name === wanted || localName(name) === wanted) return value
  }
  return undefined
}

function localName(name: string): string {
  const colon = name.lastIndexOf(':')
  return colon === -1 ? name : name.slice(colon + 1)
}

function normalizeWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim()
}

// Date.parse accepts partial dates and rolls impossible calendar values forward.
// Validate RFC3339 syntax and calendar fields before asking Date to normalize the offset.
const RFC3339_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(?:[Zz]|([+-])(\d{2}):(\d{2}))$/

function normalizeDate(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const match = RFC3339_DATE_TIME.exec(value)
  if (match === null) return undefined

  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  const hour = Number(match[4])
  const minute = Number(match[5])
  const second = Number(match[6])
  const millisecond = Number((match[7] ?? '').padEnd(3, '0').slice(0, 3))
  const offsetSign = match[8]
  const offsetHour = Number(match[9] ?? 0)
  const offsetMinute = Number(match[10] ?? 0)

  if (month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month)) return undefined
  if (hour > 23 || minute > 59 || second > 59) return undefined
  if (offsetHour > 23 || offsetMinute > 59) return undefined

  const date = new Date(0)
  date.setUTCFullYear(year, month - 1, day)
  date.setUTCHours(hour, minute, second, millisecond)

  const offsetMs = (offsetSign === '-' ? -1 : 1) * (offsetHour * 60 + offsetMinute) * 60_000
  const normalized = new Date(date.getTime() - offsetMs)
  if (!Number.isFinite(normalized.getTime())) return undefined
  const normalizedYear = normalized.getUTCFullYear()
  if (normalizedYear < 0 || normalizedYear > 9999) return undefined
  return normalized.toISOString()
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) {
    const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
    return leapYear ? 29 : 28
  }
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31
}

function parseNonNegativeInteger(value: string): number | undefined {
  if (!/^[0-9]+$/.test(value)) return undefined
  const parsed = Number(value)
  return Number.isSafeInteger(parsed) ? parsed : undefined
}

function nonEmpty(value: string | undefined): string | undefined {
  return value === undefined || value.length === 0 ? undefined : value
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9A-Fa-f]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (entity, code: string) => {
    if (code === 'amp') return '&'
    if (code === 'lt') return '<'
    if (code === 'gt') return '>'
    if (code === 'quot') return '"'
    if (code === 'apos') return "'"
    const hexadecimal = code.startsWith('#x')
    const numeric = Number.parseInt(code.slice(hexadecimal ? 2 : 1), hexadecimal ? 16 : 10)
    if (!Number.isFinite(numeric) || numeric < 0 || numeric > 0x10ffff || (numeric >= 0xd800 && numeric <= 0xdfff)) {
      throw new Error('invalid numeric XML entity')
    }
    return String.fromCodePoint(numeric)
  })
}
