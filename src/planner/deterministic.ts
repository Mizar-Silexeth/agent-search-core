import type { ProviderDiagnostic, SearchFilters, SearchKind } from '../types.js'
import type {
  DeterministicPlannerOptions,
  PlanOptions,
  PlannerInput,
  QueryPlan,
  QueryPlanner,
} from './types.js'
import { isSearchKind } from './types.js'

const DEFAULT_MAX_QUERIES = 4
const DEFAULT_MAX_QUERY_CHARS = 256

const QUESTION_PREFIXES = [
  /^what\s+is\s+/i,
  /^what\s+are\s+/i,
  /^how\s+to\s+/i,
  /^how\s+do\s+/i,
  /^why\s+/i,
  /^when\s+/i,
  /^where\s+/i,
  /^which\s+/i,
  /^who\s+/i,
  /^请介绍\s*/,
  /^什么是\s*/,
  /^为什么\s*/,
  /^如何\s*/,
  /^怎么\s*/,
]

const KIND_RULES: ReadonlyArray<readonly [SearchKind, RegExp]> = [
  ['security', /\b(cve-\d{4}-\d+|vulnerabilit\w*|security advisory|exploit|cisa\s*kev|nvd)\b/i],
  ['github', /\b(github|gitlab|repository|repo|issue|pull request|commit|release)\b/i],
  ['npm', /\b(npm|node\.js|nodejs|package\.json|pnpm|yarn)\b/i],
  ['arxiv', /\b(arxiv|preprint|paper|study|research)\b/i],
  ['docs', /\b(documentation|docs|api reference|guide|manual|tutorial)\b/i],
  ['news', /\b(news|today|latest|announcement|press release)\b/i],
  ['knowledge', /\b(local|notes?|knowledge base|my files?|本地|笔记|知识库)\b/i],
  ['site', /\b(site:|website|homepage|官网)\b/i],
]

function assertIntegerOption(name: string, value: number, minimum: number, maximum: number): void {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${name} must be an integer between ${minimum} and ${maximum}`)
  }
}

export function cleanQueryText(value: string, maximum = DEFAULT_MAX_QUERY_CHARS): string {
  const normalized = value
    .normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/[\u200b-\u200d\ufeff]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  return normalized.slice(0, maximum)
}

function uniqueStrings(values: readonly string[], maximum: number): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const raw of values) {
    const value = cleanQueryText(raw)
    if (value.length === 0) continue
    const key = value.toLocaleLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    result.push(value)
    if (result.length >= maximum) break
  }
  return result
}

function extractQuotedPhrases(value: string): string[] {
  const phrases: string[] = []
  const patterns = [/["“]([^"”]+)["”]/g, /['‘]([^'’]+)['’]/g]
  for (const pattern of patterns) {
    for (const match of value.matchAll(pattern)) {
      const phrase = match[1]
      if (phrase !== undefined && phrase.trim().length >= 2) phrases.push(phrase.trim())
    }
  }
  return phrases
}

function stripQuestionPrefix(value: string): string | undefined {
  for (const prefix of QUESTION_PREFIXES) {
    if (!prefix.test(value)) continue
    const stripped = value.replace(prefix, '').trim()
    if (stripped.length >= 2 && stripped.toLocaleLowerCase() !== value.toLocaleLowerCase()) return stripped
  }
  return undefined
}

function splitDeterministicSegments(value: string): string[] {
  return value
    .split(/[\n\r;；?？]+/)
    .map(segment => cleanQueryText(segment))
    .filter(segment => segment.length > 0)
}

function inferKinds(value: string): SearchKind[] {
  const kinds: SearchKind[] = []
  for (const [kind, pattern] of KIND_RULES) {
    if (pattern.test(value)) kinds.push(kind)
  }
  return kinds.length > 0 ? kinds : ['web']
}

function extractSiteDomains(value: string): { domains: string[]; text: string } {
  const domains: string[] = []
  const text = value.replace(/\bsite:([^\s]+)/gi, (_match, raw: string) => {
    const candidate = raw.trim().toLocaleLowerCase().replace(/^https?:\/\//, '').split('/')[0] ?? ''
    if (/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(candidate)) {
      domains.push(candidate)
    }
    return ' '
  })
  return { domains: [...new Set(domains)], text }
}

function copyFilters(filters: SearchFilters | undefined, domains: readonly string[]): SearchFilters {
  const mergedDomains = [...new Set([...(filters?.domains ?? []), ...domains])]
  return {
    ...(mergedDomains.length > 0 ? { domains: mergedDomains } : {}),
    ...(filters?.excludeDomains !== undefined ? { excludeDomains: [...filters.excludeDomains] } : {}),
    ...(filters?.languages !== undefined ? { languages: [...filters.languages] } : {}),
    ...(filters?.since !== undefined ? { since: filters.since } : {}),
    ...(filters?.until !== undefined ? { until: filters.until } : {}),
    ...(filters?.maxAgeDays !== undefined ? { maxAgeDays: filters.maxAgeDays } : {}),
    ...(filters?.includeContent !== undefined ? { includeContent: filters.includeContent } : {}),
    ...(filters?.metadata !== undefined ? { metadata: { ...filters.metadata } } : {}),
  }
}

function diagnostic(
  level: ProviderDiagnostic['level'],
  code: string,
  message: string,
  metadata?: Readonly<Record<string, unknown>>,
): ProviderDiagnostic {
  return {
    level,
    code,
    message,
    provider: 'planner',
    ...(metadata === undefined ? {} : { metadata }),
  }
}

export class DeterministicQueryPlanner implements QueryPlanner {
  readonly #maxQueries: number
  readonly #maxQueryChars: number

  constructor(options: DeterministicPlannerOptions = {}) {
    this.#maxQueries = options.maxQueries ?? DEFAULT_MAX_QUERIES
    this.#maxQueryChars = options.maxQueryChars ?? DEFAULT_MAX_QUERY_CHARS
    assertIntegerOption('maxQueries', this.#maxQueries, 1, 16)
    assertIntegerOption('maxQueryChars', this.#maxQueryChars, 16, 4_096)
  }

  async plan(input: PlannerInput, _options: PlanOptions = {}): Promise<QueryPlan> {
    if (typeof input.text !== 'string') throw new Error('planner input.text must be a string')

    const diagnostics: ProviderDiagnostic[] = []
    const extracted = extractSiteDomains(input.text)
    const full = cleanQueryText(extracted.text, this.#maxQueryChars)
    if (full.length < input.text.trim().length && input.text.trim().length > this.#maxQueryChars) {
      diagnostics.push(diagnostic('warn', 'planner_query_truncated', 'query text was truncated to the planner limit', {
        limit: this.#maxQueryChars,
        observed: input.text.trim().length,
      }))
    }

    const segments = splitDeterministicSegments(extracted.text)
    const candidates: string[] = [full, ...segments]
    for (const segment of segments) {
      const stripped = stripQuestionPrefix(segment)
      if (stripped !== undefined) candidates.push(stripped)
    }
    candidates.push(...extractQuotedPhrases(extracted.text))

    const queries = uniqueStrings(candidates, this.#maxQueries)
    const explicitKinds = (input.kinds ?? []).filter(isSearchKind)
    const kinds = explicitKinds.length > 0 ? [...new Set(explicitKinds)] : inferKinds(full)
    const filters = copyFilters(input.filters, extracted.domains)

    if (queries.length === 0) {
      diagnostics.push(diagnostic('warn', 'planner_empty_query', 'query text is empty after normalization'))
    }
    diagnostics.push(diagnostic('info', 'planner_deterministic', 'deterministic query plan generated', {
      queryCount: queries.length,
      kinds,
      extractedDomains: extracted.domains,
    }))

    return { queries, kinds, filters, strategy: 'deterministic', diagnostics }
  }
}
