import { createHash } from 'node:crypto'
import type { IndexChunkInput } from './types.js'

const TOKEN_PATTERN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|[\p{L}\p{N}]+/gu
const ATX_HEADING = /^[ \t]{0,3}(#{1,6})[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/u
const SETEXT_UNDERLINE = /^(=+|-+)[ \t]*$/u
const FENCE = /^[ \t]{0,3}(`{3,}|~{3,})/u

export function normalizeContent(content: string): string {
  return content.replace(/\r\n?/g, '\n')
}

export function foldTerm(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}

export function tokenize(text: string): string[] {
  return [...new Set((text.match(TOKEN_PATTERN) ?? []).map(foldTerm))]
}

/** FTS5 unicode61 needs explicit separators around unsegmented CJK characters. */
export function textForIndex(text: string): string {
  return text.replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu, character => ` ${character} `)
}

export function hashContent(content: string): string {
  return createHash('sha256').update(normalizeContent(content), 'utf8').digest('hex')
}

export function compactSnippet(content: string): string {
  const compact = content.replace(/\s+/g, ' ').trim()
  return compact.length <= 320 ? compact : `${compact.slice(0, 317)}...`
}

export function autoChunkContent(
  content: string,
  maxChunkChars: number,
  maxChunks: number,
): IndexChunkInput[] {
  const normalized = normalizeContent(content)
  if (normalized.length === 0 || maxChunks <= 0) return []

  const lineStarts = buildLineStarts(normalized)
  const headings = findHeadings(normalized)
  const ranges: Array<{ start: number; end: number; heading?: { raw: string; text: string } }> = []
  const first = headings[0]
  if (first !== undefined && normalized.slice(0, first.start).trim().length > 0) {
    ranges.push({ start: 0, end: first.start })
  }
  for (let index = 0; index < headings.length; index += 1) {
    const heading = headings[index]
    if (heading === undefined) continue
    ranges.push({
      start: heading.start,
      end: headings[index + 1]?.start ?? normalized.length,
      heading: { raw: heading.raw, text: heading.text },
    })
  }
  if (headings.length === 0) ranges.push({ start: 0, end: normalized.length })

  const chunks: IndexChunkInput[] = []
  for (const range of ranges) {
    const stops = chunkStops(normalized, range.start, range.end, maxChunkChars)
    for (let index = 0; index < stops.length; index += 1) {
      if (chunks.length >= maxChunks) return chunks
      const start = stops[index]
      const end = stops[index + 1]
      if (start === undefined || end === undefined) continue
      const text = normalized.slice(start, end)
      if (text.trim().length === 0) continue
      const lineStart = lineNumberAt(lineStarts, start)
      const lineEnd = lineNumberAt(lineStarts, Math.max(start, end - 1))
      const baseLocator = range.heading === undefined
        ? `lines ${lineStart}-${lineEnd}`
        : `${range.heading.raw} (lines ${lineStart}-${lineEnd})`
      const partSuffix = stops.length === 1 ? '' : ` [part ${index + 1}]`
      chunks.push({
        content: text,
        locator: `${baseLocator}${partSuffix}`,
        ...(range.heading === undefined ? {} : { heading: range.heading.raw }),
      })
    }
  }
  return chunks
}

function findHeadings(content: string): Array<{ start: number; raw: string; text: string }> {
  const headings: Array<{ start: number; raw: string; text: string }> = []
  let lineStart = 0
  let fence: { character: string; length: number } | undefined
  let previousLine: { start: number; end: number; value: string } | undefined

  while (lineStart <= content.length) {
    const newline = content.indexOf('\n', lineStart)
    const lineEnd = newline === -1 ? content.length : newline
    const value = content.slice(lineStart, lineEnd)
    const fenceMatch = FENCE.exec(value)

    if (fence !== undefined) {
      if (fenceMatch !== null
        && fenceMatch[1]?.[0] === fence.character
        && (fenceMatch[1]?.length ?? 0) >= fence.length) {
        fence = undefined
      }
      previousLine = undefined
      lineStart = lineEnd + 1
      continue
    }
    if (fenceMatch !== null) {
      fence = {
        character: fenceMatch[1]?.[0] ?? '`',
        length: fenceMatch[1]?.length ?? 3,
      }
      previousLine = undefined
      lineStart = lineEnd + 1
      continue
    }

    const atx = ATX_HEADING.exec(value)
    if (atx !== null) {
      const text = atx[2]?.trim() ?? ''
      if (text.length > 0) headings.push({ start: lineStart, raw: value.trim(), text })
      previousLine = undefined
    } else {
      if (previousLine !== undefined
        && previousLine.value.trim().length > 0
        && SETEXT_UNDERLINE.test(value)) {
        const text = previousLine.value.trim()
        if (!ATX_HEADING.test(text) && text.length > 0) {
          headings.push({ start: previousLine.start, raw: text, text })
        }
      }
      previousLine = { start: lineStart, end: lineEnd, value }
    }

    if (newline === -1) break
    lineStart = lineEnd + 1
  }
  return headings
}

function chunkStops(content: string, start: number, end: number, maxChunkChars: number): number[] {
  const stops = [start]
  let cursor = start
  while (cursor < end) {
    let stop = Math.min(end, cursor + maxChunkChars)
    if (stop < end) {
      const newline = content.lastIndexOf('\n', stop - 1)
      if (newline >= cursor) stop = newline + 1
    }
    if (stop <= cursor) stop = Math.min(end, cursor + maxChunkChars)
    stops.push(stop)
    cursor = stop
  }
  return stops
}

function buildLineStarts(content: string): number[] {
  const starts = [0]
  for (let index = 0; index < content.length; index += 1) {
    if (content[index] === '\n') starts.push(index + 1)
  }
  return starts
}

function lineNumberAt(lineStarts: readonly number[], offset: number): number {
  let low = 0
  let high = lineStarts.length - 1
  while (low <= high) {
    const middle = Math.floor((low + high) / 2)
    const value = lineStarts[middle]
    if (value === undefined) break
    if (value <= offset) low = middle + 1
    else high = middle - 1
  }
  return Math.max(1, low)
}
