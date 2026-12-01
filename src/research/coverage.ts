import type { SearchEvidence, SearchQuery } from '../types.js'
import type { ResearchAssessment, ResearchAssessmentInput } from './types.js'

const LATIN_TERM = /[a-z0-9][a-z0-9._+-]*/gi
const CJK_RUN = /[\u4e00-\u9fff]+/g
const LATIN_STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'can', 'could', 'does', 'for',
  'from', 'how', 'in', 'is', 'it', 'of', 'on', 'or', 'should', 'that', 'the',
  'this', 'to', 'was', 'were', 'what', 'when', 'where', 'which', 'who', 'why',
  'with', '请', '请问',
])
const CJK_FILLERS = new Set(['为什么', '为何', '怎么', '如何', '怎样', '什么', '哪些', '是否', '能不能', '可不可以', '该不该', '有没有', '是不是', '多少', '几个', '一下', '帮我', '请'])

function uniqueTerms(values: readonly string[]): string[] {
  return [...new Set(values.filter(value => value.length > 0))]
}

/** Extract stable coverage terms without letting CJK bigrams inflate the denominator. */
export function coverageTerms(query: string): string[] {
  const lower = query.toLowerCase()
  const terms: string[] = []
  for (const match of lower.matchAll(LATIN_TERM)) {
    const term = match[0]
    if (term.length < 2 || LATIN_STOPWORDS.has(term)) continue
    terms.push(term)
  }
  for (const match of lower.matchAll(CJK_RUN)) {
    const run = match[0]
    if (CJK_FILLERS.has(run)) continue
    if (run.length <= 4) {
      terms.push(run)
      continue
    }
    // Long CJK runs are represented by their leading and trailing four-character
    // windows. This keeps the estimate sensitive to entity names without turning
    // a single sentence into dozens of near-duplicate bigrams.
    terms.push(run.slice(0, 4))
    if (run.length > 4) terms.push(run.slice(-4))
  }
  return uniqueTerms(terms).slice(0, 64)
}

function evidenceText(item: SearchEvidence): string {
  return [
    item.title,
    item.snippet,
    item.content ?? '',
    item.url ?? '',
    ...Object.values(item.metadata).filter((value): value is string => typeof value === 'string'),
  ].join(' ').toLowerCase()
}

function containsTerm(haystack: string, term: string): boolean {
  if (/^[a-z0-9]/.test(term)) {
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i').test(haystack)
  }
  return haystack.includes(term)
}

function hostOf(item: SearchEvidence): string | undefined {
  if (item.url === undefined) return undefined
  try {
    return new URL(item.url).host.toLowerCase()
  } catch {
    return undefined
  }
}

/** Explainable coverage estimate used by the default research assessor. */
export function assessCoverage(input: ResearchAssessmentInput): ResearchAssessment {
  const terms = coverageTerms(input.query.text)
  const texts = input.evidence.map(evidenceText)
  const coveredTerms = terms.filter(term => texts.some(text => containsTerm(text, term)))
  const missingTerms = terms.filter(term => !coveredTerms.includes(term))
  const coverage = terms.length === 0
    ? (input.evidence.length > 0 ? 1 : 0)
    : coveredTerms.length / terms.length
  const uniqueProviders = new Set(input.evidence.map(item => item.provider)).size
  const uniqueHosts = new Set(input.evidence.map(hostOf).filter((host): host is string => host !== undefined)).size
  return {
    coverage,
    coveredTerms,
    missingTerms,
    sufficient: input.evidence.length > 0 && coverage >= input.targetCoverage,
    uniqueProviders,
    uniqueHosts,
  }
}

export class HeuristicResearchAssessor {
  assess(input: ResearchAssessmentInput): ResearchAssessment {
    return assessCoverage(input)
  }
}

export function emptyAssessment(query: SearchQuery): ResearchAssessment {
  return assessCoverage({ query, evidence: [], round: 0, targetCoverage: 1 })
}
