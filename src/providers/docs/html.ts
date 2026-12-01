export interface ExtractedDocument {
  readonly title?: string
  readonly text: string
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  copy: '©',
  reg: '®',
  mdash: '—',
  ndash: '–',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
}

const SKIP_ELEMENTS = new Set(['script', 'style', 'noscript', 'template', 'svg', 'nav', 'footer', 'aside', 'form'])
const VOID_ELEMENTS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'])
const BLOCK_ELEMENTS = new Set([
  'address', 'article', 'blockquote', 'dd', 'div', 'dl', 'dt', 'fieldset', 'figcaption', 'figure',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'header', 'hr', 'li', 'main', 'ol', 'p', 'pre', 'section',
  'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'ul',
])

function decodeCodePoint(value: number): string {
  try {
    return String.fromCodePoint(value)
  } catch {
    return '\uFFFD'
  }
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) => decodeCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_match, decimal: string) => decodeCodePoint(Number.parseInt(decimal, 10)))
    .replace(/&([a-z][a-z0-9]+);/gi, (match, name: string) => NAMED_ENTITIES[name.toLowerCase()] ?? match)
}

function normalizeText(value: string): string {
  return decodeHtmlEntities(value).replace(/\s+/g, ' ').trim()
}

function findTagEnd(html: string, start: number): number {
  let quote = ''
  for (let index = start + 1; index < html.length; index += 1) {
    const char = html[index]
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

function parseTag(raw: string): { closing: boolean; name: string; selfClosing: boolean } | undefined {
  const match = /^<\s*(\/?)\s*([^\s/>]+)/.exec(raw)
  const name = match?.[2]?.toLowerCase()
  if (name === undefined) return undefined
  return {
    closing: match?.[1] === '/',
    name,
    selfClosing: /\/\s*>$/.test(raw),
  }
}

function attributeValue(raw: string, name: string): string | undefined {
  const pattern = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s/>]+))`, 'i')
  const match = pattern.exec(raw)
  return match?.[1] ?? match?.[2] ?? match?.[3]
}

function isHidden(raw: string): boolean {
  if (/(?:^|\s)hidden(?:\s|=|\/?>)/i.test(raw)) return true
  if (attributeValue(raw, 'aria-hidden')?.toLowerCase() === 'true') return true
  const style = attributeValue(raw, 'style')
  return style !== undefined && /(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(style)
}

export function extractReadableDocument(html: string, maxChars: number): ExtractedDocument {
  const visible: string[] = []
  let titleParts: string[] = []
  let headingParts: string[] = []
  let titleTag = false
  let headingTag: string | undefined
  let skipElement: { name: string; depth: number } | undefined
  let index = 0

  const pushVisible = (value: string): void => {
    if (skipElement === undefined && !titleTag && headingTag === undefined) visible.push(value)
  }

  while (index < html.length) {
    if (html.startsWith('<!--', index)) {
      const end = html.indexOf('-->', index + 4)
      index = end === -1 ? html.length : end + 3
      continue
    }

    if (html[index] !== '<') {
      const next = html.indexOf('<', index)
      const end = next === -1 ? html.length : next
      const text = html.slice(index, end)
      if (skipElement === undefined) {
        if (titleTag) titleParts.push(text)
        else if (headingTag !== undefined) {
          headingParts.push(text)
          visible.push(text)
        }
        else pushVisible(text)
      }
      index = end
      continue
    }

    const tagEnd = findTagEnd(html, index)
    if (tagEnd === -1) break
    const raw = html.slice(index, tagEnd + 1)
    const tag = parseTag(raw)
    index = tagEnd + 1
    if (tag === undefined) continue

    if (skipElement !== undefined) {
      if (tag.name === skipElement.name) {
        if (tag.closing) {
          skipElement.depth -= 1
          if (skipElement.depth === 0) skipElement = undefined
        } else if (!tag.selfClosing && !VOID_ELEMENTS.has(tag.name)) {
          skipElement.depth += 1
        }
      }
      continue
    }

    if (tag.closing) {
      if (tag.name === 'title') {
        titleTag = false
      } else if (tag.name === headingTag) {
        headingTag = undefined
      }
      if (BLOCK_ELEMENTS.has(tag.name)) visible.push('\n')
      continue
    }

    if (SKIP_ELEMENTS.has(tag.name)) {
      if (!tag.selfClosing && !VOID_ELEMENTS.has(tag.name)) skipElement = { name: tag.name, depth: 1 }
      continue
    }
    if (isHidden(raw)) {
      if (!tag.selfClosing && !VOID_ELEMENTS.has(tag.name)) skipElement = { name: tag.name, depth: 1 }
      continue
    }

    if (tag.name === 'title') {
      titleTag = true
      titleParts = []
      continue
    }
    if (/^h[1-6]$/.test(tag.name)) {
      headingTag = tag.name
      headingParts = []
      visible.push('\n')
      continue
    }
    if (BLOCK_ELEMENTS.has(tag.name) || tag.name === 'br') visible.push('\n')
  }

  const extractedTitle = normalizeText(titleParts.join(''))
  const extractedHeading = normalizeText(headingParts.join(''))
  const text = normalizeText(visible.join('')).slice(0, maxChars)
  const title = extractedTitle.length > 0 ? extractedTitle : extractedHeading.length > 0 ? extractedHeading : undefined
  return title === undefined ? { text } : { title, text }
}
