import type {
  KnowledgeChunk,
  KnowledgeFile,
  TokenPosition,
} from './types.js'

const TOKEN_PATTERN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|[\p{L}\p{N}]+/gu
const ATX_HEADING = /^[ \t]{0,3}(#{1,6})[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/u
const SETEXT_UNDERLINE = /^(=+|-+)[ \t]*$/u

export interface ChunkingResult {
  readonly chunks: readonly KnowledgeChunk[]
  readonly omittedChunks: number
}

export function normalizeContent(content: string): string {
  return content.replace(/\r\n?/g, '\n')
}

export function tokenizeWithPositions(text: string): TokenPosition[] {
  const tokens: TokenPosition[] = []
  for (const match of text.matchAll(TOKEN_PATTERN)) {
    if (match.index === undefined) continue
    tokens.push({
      term: foldTerm(match[0]),
      start: match.index,
      end: match.index + match[0].length,
    })
  }
  return tokens
}

export function tokenize(text: string): string[] {
  return [...new Set(tokenizeWithPositions(text).map(token => token.term))]
}

/** FTS5's unicode61 tokenizer needs help with unsegmented CJK text. */
export function textForIndex(text: string): string {
  return text.replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu, character => ` ${character} `)
}

export function chunkKnowledgeFile(
  file: KnowledgeFile,
  maxChunkChars: number,
  maxChunksPerFile: number,
): ChunkingResult {
  const markdown = file.relativePath.toLowerCase().endsWith('.md')
    || file.relativePath.toLowerCase().endsWith('.markdown')
  const lineStarts = buildLineStarts(file.content)
  const budget: ChunkBudget = {
    chunks: [],
    maxChunks: Math.max(0, Math.floor(maxChunksPerFile)),
    omittedChunks: 0,
  }

  if (markdown) chunkMarkdown(file, maxChunkChars, lineStarts, budget)
  else chunkPlainText(file, maxChunkChars, lineStarts, budget)

  return {
    chunks: budget.chunks,
    omittedChunks: budget.omittedChunks,
  }
}

interface ChunkBudget {
  readonly chunks: KnowledgeChunk[]
  readonly maxChunks: number
  omittedChunks: number
}

interface MarkdownHeading {
  readonly start: number
  readonly raw: string
  readonly text: string
}

function chunkMarkdown(
  file: KnowledgeFile,
  maxChunkChars: number,
  lineStarts: readonly number[],
  budget: ChunkBudget,
): void {
  const content = file.content
  if (content.length === 0) return

  const lines = linesWithOffsets(content)
  const headings: MarkdownHeading[] = []
  let fence: { character: string; length: number } | undefined
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    if (line === undefined) continue
    const value = content.slice(line.start, line.end)
    const fenceMatch = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(value)
    if (fence !== undefined) {
      if (fenceMatch !== null
        && fenceMatch[1]?.[0] === fence.character
        && (fenceMatch[1]?.length ?? 0) >= fence.length) {
        fence = undefined
      }
      continue
    }
    if (fenceMatch !== null) {
      fence = {
        character: fenceMatch[1]?.[0] ?? '`',
        length: fenceMatch[1]?.length ?? 3,
      }
      continue
    }

    const atx = ATX_HEADING.exec(value)
    if (atx !== null) {
      const text = atx[2]?.trim() ?? ''
      if (text.length > 0) {
        headings.push({ start: line.start, raw: value.trim(), text })
      }
      continue
    }

    const next = lines[index + 1]
    if (next !== undefined && value.trim().length > 0 && SETEXT_UNDERLINE.test(content.slice(next.start, next.end))) {
      const text = value.trim()
      if (!ATX_HEADING.test(text) && text.length > 0) {
        headings.push({ start: line.start, raw: text, text })
      }
    }
  }

  const firstHeading = headings[0]
  if (firstHeading !== undefined && content.slice(0, firstHeading.start).trim().length > 0) {
    appendRangeChunks(file, 0, firstHeading.start, maxChunkChars, lineStarts, budget)
  }

  for (let index = 0; index < headings.length; index += 1) {
    const heading = headings[index]
    if (heading === undefined) continue
    const end = headings[index + 1]?.start ?? content.length
    appendRangeChunks(file, heading.start, end, maxChunkChars, lineStarts, budget, heading)
  }

  if (headings.length === 0 && content.trim().length > 0) {
    appendRangeChunks(file, 0, content.length, maxChunkChars, lineStarts, budget)
  }
}

function chunkPlainText(
  file: KnowledgeFile,
  maxChunkChars: number,
  lineStarts: readonly number[],
  budget: ChunkBudget,
): void {
  if (file.content.length === 0) return
  appendRangeChunks(file, 0, file.content.length, maxChunkChars, lineStarts, budget)
}

function appendRangeChunks(
  file: KnowledgeFile,
  start: number,
  end: number,
  maxChunkChars: number,
  lineStarts: readonly number[],
  budget: ChunkBudget,
  heading?: MarkdownHeading,
): void {
  const content = file.content
  const rangeChunkCount = budget.chunks.length < budget.maxChunks
    ? countRangeChunks(content, start, end, maxChunkChars)
    : 0
  let cursor = start
  let partIndex = 0

  while (cursor < end) {
    const partStart = cursor
    const stop = nextChunkStop(content, cursor, end, maxChunkChars)
    const text = content.slice(partStart, stop)
    cursor = stop
    partIndex += 1
    if (text.trim().length === 0) continue

    if (budget.chunks.length >= budget.maxChunks) {
      budget.omittedChunks += 1
      continue
    }

    const lineStart = lineNumberAt(lineStarts, partStart)
    const lineEnd = lineNumberAt(lineStarts, Math.max(partStart, stop - 1))
    budget.chunks.push({
      filePath: file.filePath,
      rootPath: file.rootPath,
      relativePath: file.relativePath,
      sourceContent: content,
      text,
      startOffset: partStart,
      endOffset: stop,
      lineStart,
      lineEnd,
      ...(heading === undefined ? {} : {
        heading: heading.raw,
        headingText: heading.text,
        ...(rangeChunkCount === 1 ? {} : { part: partIndex }),
      }),
    })
  }
}

function countRangeChunks(content: string, start: number, end: number, maxChunkChars: number): number {
  let count = 0
  let cursor = start
  while (cursor < end) {
    cursor = nextChunkStop(content, cursor, end, maxChunkChars)
    count += 1
  }
  return count
}

function nextChunkStop(content: string, cursor: number, end: number, maxChunkChars: number): number {
  let stop = Math.min(end, cursor + maxChunkChars)
  if (stop < end) {
    const newline = content.lastIndexOf('\n', stop - 1)
    if (newline >= cursor) stop = newline + 1
  }
  if (stop <= cursor) stop = Math.min(end, cursor + maxChunkChars)
  return stop
}

function linesWithOffsets(content: string): Array<{ start: number; end: number }> {
  const lines: Array<{ start: number; end: number }> = []
  let start = 0
  while (start <= content.length) {
    const newline = content.indexOf('\n', start)
    if (newline === -1) {
      lines.push({ start, end: content.length })
      break
    }
    lines.push({ start, end: newline })
    start = newline + 1
  }
  return lines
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

export function findCitationRange(
  chunk: KnowledgeChunk,
  queryTerms: readonly string[],
): { start: number; end: number } {
  const chunkText = chunk.sourceContent.slice(chunk.startOffset, chunk.endOffset)
  let bestStart = -1
  let bestEnd = -1

  for (const term of queryTerms) {
    const direct = chunkText.match(new RegExp(escapeRegExp(term), 'iu'))
    if (direct !== null && direct.index !== undefined) {
      consider(direct.index, direct.index + direct[0].length)
    }
  }

  if (bestStart === -1) {
    const positioned = tokenizeWithPositions(chunkText)
    const foldedQueryTerms = queryTerms.map(foldTerm)
    for (const token of positioned) {
      const foldedToken = foldTerm(token.term)
      if (foldedQueryTerms.some(term => foldedToken.startsWith(term))) {
        consider(token.start, token.end)
      }
    }
  }

  if (bestStart === -1) {
    const fallback = tokenizeWithPositions(chunkText)[0]
    if (fallback !== undefined) consider(fallback.start, fallback.end)
  }

  const absoluteStart = chunk.startOffset + Math.max(0, bestStart)
  const absoluteEnd = chunk.startOffset + Math.max(bestEnd, bestStart + 1)
  let start = Math.max(chunk.startOffset, absoluteStart - 120)
  let end = Math.min(chunk.endOffset, absoluteEnd + 240)
  if (end - start > 600) {
    start = Math.max(chunk.startOffset, absoluteStart - 120)
    end = Math.min(chunk.endOffset, start + 600)
  }

  return { start, end }

  function consider(start: number, end: number): void {
    if (bestStart === -1 || start < bestStart || (start === bestStart && end > bestEnd)) {
      bestStart = start
      bestEnd = end
    }
  }
}

export function compactSnippet(value: string): string {
  const compact = value.replace(/\s+/g, ' ').trim()
  if (compact.length <= 320) return compact
  return `${compact.slice(0, 317)}...`
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function foldTerm(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
}
