const LATIN_TERM = /^[a-z0-9][a-z0-9._+-]*$/
const LATIN_WORDS = /[a-z0-9][a-z0-9._+-]*/g
const CJK_RUNS = /[\u3400-\u9fff]+/g
const NUMBERS = /\d+(?:\.\d+)*(?:[-+][a-z0-9.-]+)?/gi

const STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'been', 'but', 'by', 'can', 'could',
  'did', 'do', 'does', 'for', 'from', 'had', 'has', 'have', 'how', 'in', 'into',
  'is', 'it', 'its', 'may', 'might', 'not', 'of', 'on', 'or', 'our', 'should',
  'that', 'the', 'their', 'them', 'there', 'these', 'they', 'this', 'those', 'to',
  'was', 'we', 'were', 'what', 'when', 'where', 'which', 'who', 'why', 'will',
  'with', 'would', 'you', 'your',
])

const NEGATION = /\b(?:no|not|never|without|cannot|can't|doesn't|isn't|aren't|wasn't|weren't|won't|unable|unavailable|disabled|false|incorrect|untrue)\b|(?:并非|并不|不是|没有|未|无|不可|不支持|不提供|拒绝|虚假|错误|被驳倒|被证伪)/i
const REFUTATION_CUE = /\b(?:refutes?|refuted|disproves?|disproved|contradicts?|contradicted|incorrect|false|untrue|wrong|myth)\b|(?:驳斥|证伪|不实|错误|矛盾)/i

export interface TermCoverage {
  readonly matched: string[]
  readonly missing: string[]
  readonly coverage: number
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function containsTerm(haystack: string, term: string): boolean {
  if (LATIN_TERM.test(term)) {
    return new RegExp(`(^|[^a-z0-9])${escapeRegExp(term)}(?=$|[^a-z0-9])`, 'i').test(haystack)
  }
  return haystack.toLowerCase().includes(term.toLowerCase())
}

/** Deterministic, language-aware terms. CJK runs contribute bigrams plus short whole runs. */
export function extractTerms(text: string, limit = 64): string[] {
  const lower = text.toLowerCase()
  const terms: string[] = []
  const seen = new Set<string>()
  const push = (value: string): void => {
    if (value === '' || seen.has(value) || STOPWORDS.has(value)) return
    seen.add(value)
    terms.push(value)
  }

  for (const word of lower.match(LATIN_WORDS) ?? []) {
    if (word.length === 1 && !/\d/.test(word)) continue
    push(word)
  }
  for (const run of lower.match(CJK_RUNS) ?? []) {
    if (run.length <= 12) push(run)
    for (let index = 0; index + 1 < run.length; index += 1) push(run.slice(index, index + 2))
  }
  return terms.slice(0, limit)
}

export function coverageOf(claimTerms: readonly string[], text: string): TermCoverage {
  if (claimTerms.length === 0) return { matched: [], missing: [], coverage: 0 }
  const matched = claimTerms.filter(term => containsTerm(text, term))
  const missing = claimTerms.filter(term => !containsTerm(text, term))
  return { matched, missing, coverage: matched.length / claimTerms.length }
}

export function hasNegation(text: string): boolean {
  return NEGATION.test(text)
}

export function hasRefutationCue(text: string): boolean {
  return REFUTATION_CUE.test(text)
}

export function extractNumbers(text: string): string[] {
  return [...new Set((text.match(NUMBERS) ?? []).map(value => value.toLowerCase()))]
}

export function hasNumericMismatch(claim: string, text: string): boolean {
  const claimNumbers = extractNumbers(claim)
  if (claimNumbers.length === 0) return false
  const textNumbers = new Set(extractNumbers(text))
  return textNumbers.size > 0 && claimNumbers.every(value => !textNumbers.has(value))
}

export function findExactOccurrences(content: string, quote: string): number[] {
  if (quote === '') return []
  const starts: number[] = []
  let from = 0
  for (;;) {
    const index = content.indexOf(quote, from)
    if (index < 0) break
    starts.push(index)
    from = index + Math.max(1, quote.length)
  }
  return starts
}

export interface TextRange {
  readonly start: number
  readonly end: number
  readonly text: string
}

function trimRange(content: string, start: number, end: number): TextRange {
  while (start < end && /\s/.test(content[start] ?? '')) start += 1
  while (end > start && /\s/.test(content[end - 1] ?? '')) end -= 1
  return { start, end, text: content.slice(start, end) }
}

/** Sentence ranges keep original offsets, so every returned quote remains slice-verifiable. */
export function sentenceRanges(content: string): TextRange[] {
  const ranges: TextRange[] = []
  const pattern = /[^。！？!?\n]+?(?:[。！？!?]+|\.(?=\s|$)|[\n]|$)/g
  for (const match of content.matchAll(pattern)) {
    const start = match.index ?? 0
    const range = trimRange(content, start, start + match[0].length)
    if (range.text !== '') ranges.push(range)
  }
  return ranges
}

/** Pick the most claim-relevant sentence, or a bounded window around the first term. */
export function bestTextWindow(content: string, claimTerms: readonly string[], maxChars = 600): TextRange | undefined {
  if (content === '') return undefined
  if (content.length <= maxChars) return trimRange(content, 0, content.length)

  let best: TextRange | undefined
  let bestScore = -1
  for (const range of sentenceRanges(content)) {
    const score = coverageOf(claimTerms, range.text).coverage
    if (score > bestScore) {
      best = range
      bestScore = score
    }
    if (score === 1) break
  }
  if (best !== undefined && bestScore > 0 && best.text.length <= maxChars) return best

  const lower = content.toLowerCase()
  let first = -1
  for (const term of claimTerms) {
    const index = lower.indexOf(term.toLowerCase())
    if (index >= 0 && (first < 0 || index < first)) first = index
  }
  if (first < 0) return undefined
  const start = Math.max(0, first - Math.floor(maxChars / 3))
  const end = Math.min(content.length, start + maxChars)
  return trimRange(content, start, end)
}

/** Focus a possibly long citation without changing its absolute offsets. */
export function focusQuote(
  content: string,
  quote: string,
  start: number,
  claimTerms: readonly string[],
  maxChars = 600,
): TextRange | undefined {
  if (quote.length <= maxChars) return { start, end: start + quote.length, text: quote }
  const focused = bestTextWindow(quote, claimTerms, maxChars)
  return focused === undefined ? undefined : { start: start + focused.start, end: start + focused.end, text: focused.text }
}
