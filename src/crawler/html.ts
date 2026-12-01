import { canonicalHttpUrl } from './url.js'

export interface ExtractedCrawlDocument {
  readonly title?: string
  readonly content: string
  readonly language: string
  readonly links: readonly string[]
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  copy: '©', reg: '®', trade: '™', mdash: '—', ndash: '–', hellip: '…',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
}

const SKIP_ELEMENTS = new Set(['script', 'style', 'noscript', 'template', 'svg', 'canvas', 'nav', 'footer', 'aside', 'form'])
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
  return { closing: match?.[1] === '/', name, selfClosing: /\/\s*>$/.test(raw) }
}

function attribute(raw: string, name: string): string | undefined {
  const pattern = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i')
  const match = pattern.exec(raw)
  return match?.[1] ?? match?.[2] ?? match?.[3]
}

function isHidden(raw: string): boolean {
  return /(?:^|\s)hidden(?:\s|=|\/?>)/i.test(raw)
    || /(?:^|\s)aria-hidden\s*=\s*["']true["']/i.test(raw)
    || /(?:^|\s)style\s*=\s*["'][^"']*(?:display\s*:\s*none|visibility\s*:\s*hidden)/i.test(raw)
}

function detectLanguage(content: string, declared: string | undefined): string {
  if (declared !== undefined) {
    const primary = declared.trim().toLowerCase().split(/[-_]/)[0]
    if (primary !== undefined && primary.length > 0) return primary
  }
  const sample = content.slice(0, 2_000)
  const hangul = (sample.match(/\p{Script=Hangul}/gu) ?? []).length
  const kana = (sample.match(/[\p{Script=Hiragana}\p{Script=Katakana}]/gu) ?? []).length
  const cjk = (sample.match(/\p{Script=Han}/gu) ?? []).length
  const latin = (sample.match(/[A-Za-z]/g) ?? []).length
  if (hangul > 2) return 'ko'
  if (kana > 2) return 'ja'
  if (cjk > 2) return 'zh'
  if (latin > 2) return 'en'
  return 'und'
}

export function extractCrawlDocument(
  html: string,
  baseUrl: string,
  maxContentChars: number,
  maxLinks: number,
): ExtractedCrawlDocument {
  const visible: string[] = []
  const links = new Set<string>()
  let titleParts: string[] = []
  let headingParts: string[] = []
  let fallbackHeading = ''
  let declaredLanguage: string | undefined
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
      if (titleTag) titleParts.push(text)
      else if (headingTag !== undefined) {
        headingParts.push(text)
        visible.push(text)
      } else pushVisible(text)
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
      if (tag.name === 'title') titleTag = false
      else if (tag.name === headingTag) {
        if (fallbackHeading.length === 0) fallbackHeading = normalizeText(headingParts.join(''))
        headingTag = undefined
      }
      if (BLOCK_ELEMENTS.has(tag.name) || tag.name === 'br') visible.push('\n')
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

    if (tag.name === 'html' && declaredLanguage === undefined) declaredLanguage = attribute(raw, 'lang')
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
    if (tag.name === 'a' && links.size < maxLinks) {
      const href = attribute(raw, 'href')
      if (href !== undefined) {
        const resolved = canonicalHttpUrl(decodeHtmlEntities(href), baseUrl)
        if (resolved !== undefined) links.add(resolved)
      }
    }
    if (BLOCK_ELEMENTS.has(tag.name) || tag.name === 'br') visible.push('\n')
  }

  const content = normalizeText(visible.join('')).slice(0, Math.max(1, maxContentChars))
  const extractedTitle = normalizeText(titleParts.join(''))
  const title = extractedTitle.length > 0 ? extractedTitle : fallbackHeading.length > 0 ? fallbackHeading : undefined
  return {
    ...(title === undefined ? {} : { title }),
    content,
    language: detectLanguage(content, declaredLanguage),
    links: [...links],
  }
}
