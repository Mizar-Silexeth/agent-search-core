import type { EvidenceCitation, SearchEvidence } from '../types.js'
import { validateEvidence } from '../util.js'
import type {
  ClaimAssessment,
  ClaimCitation,
  ClaimCitationOptions,
  ClaimLabel,
  ClaimMethod,
} from './types.js'
import {
  bestTextWindow,
  coverageOf,
  extractTerms,
  findExactOccurrences,
  focusQuote,
  hasNegation,
  hasNumericMismatch,
  hasRefutationCue,
} from './text.js'

export interface ScoredCitation {
  readonly evidence: SearchEvidence
  readonly citation: ClaimCitation
  readonly label: Exclude<ClaimLabel, 'unknown'>
  readonly confidence: number
  readonly coverage: number
  readonly matched: readonly string[]
  readonly score: number
  readonly reason: string
  readonly method: ClaimMethod
}

export interface HeuristicCollection {
  readonly candidates: ScoredCitation[]
  readonly diagnostics: ClaimAssessment['diagnostics']
}

function boundedInteger(value: number | undefined, fallback: number, min: number, max: number): number {
  if (value === undefined || !Number.isFinite(value)) return fallback
  return Math.max(min, Math.min(max, Math.floor(value)))
}

function normalizeCitation(
  evidence: SearchEvidence,
  content: string,
  citation: EvidenceCitation,
  claimTerms: readonly string[],
): ClaimCitation | undefined {
  if (citation.quote === '') return undefined
  let start: number
  let end: number
  const hasStart = citation.start !== undefined
  const hasEnd = citation.end !== undefined
  if (hasStart && hasEnd) {
    if (!Number.isInteger(citation.start) || !Number.isInteger(citation.end)) return undefined
    start = citation.start
    end = citation.end
    if (start < 0 || end < start || end > content.length || content.slice(start, end) !== citation.quote) return undefined
  } else if (!hasStart && !hasEnd) {
    const occurrences = findExactOccurrences(content, citation.quote)
    if (occurrences.length === 0) return undefined
    let bestStart = occurrences[0] ?? 0
    let bestCoverage = -1
    for (const candidate of occurrences) {
      const quote = content.slice(candidate, candidate + citation.quote.length)
      const coverage = coverageOf(claimTerms, quote).coverage
      if (coverage > bestCoverage) {
        bestCoverage = coverage
        bestStart = candidate
      }
    }
    start = bestStart
    end = start + citation.quote.length
  } else {
    return undefined
  }

  const focused = focusQuote(content, citation.quote, start, claimTerms)
  if (focused === undefined || focused.text === '') return undefined
  const locator = citation.locator?.trim() || evidence.title.trim() || evidence.url || `evidence:${evidence.id}`
  return {
    quote: focused.text,
    start: focused.start,
    end: focused.end,
    locator,
  }
}

function scoreCitation(
  evidence: SearchEvidence,
  citation: ClaimCitation,
  claim: string,
  claimTerms: readonly string[],
): ScoredCitation | undefined {
  const coverage = coverageOf(claimTerms, citation.quote)
  if (coverage.coverage <= 0) return undefined

  const claimNegated = hasNegation(claim)
  const quoteNegated = hasNegation(citation.quote)
  const negationMismatch = claimNegated !== quoteNegated
  const numericMismatch = hasNumericMismatch(claim, citation.quote)
  const refutationCue = hasRefutationCue(citation.quote) && !claimNegated
  const contradicted = negationMismatch || numericMismatch || refutationCue

  let label: Exclude<ClaimLabel, 'unknown'>
  let confidence: number
  let reason: string
  if (contradicted) {
    label = 'refute'
    confidence = Math.min(0.98, 0.55 + coverage.coverage * 0.35 + (numericMismatch ? 0.05 : 0))
    const causes = [
      ...(negationMismatch ? ['negation mismatch'] : []),
      ...(numericMismatch ? ['numeric mismatch'] : []),
      ...(refutationCue ? ['explicit refutation cue'] : []),
    ]
    reason = `citation covers ${coverage.matched.length}/${claimTerms.length} claim terms and contains ${causes.join(', ')}`
  } else if (coverage.coverage >= 0.75) {
    label = 'support'
    confidence = Math.min(0.98, 0.55 + coverage.coverage * 0.35 + Math.min(0.08, citation.quote.length / 5000))
    reason = `citation covers ${coverage.matched.length}/${claimTerms.length} claim terms without a contradiction cue`
  } else {
    label = 'neutral'
    confidence = Math.min(0.49, 0.2 + coverage.coverage * 0.35)
    reason = `citation is relevant but covers only ${coverage.matched.length}/${claimTerms.length} claim terms`
  }

  return {
    evidence,
    citation,
    label,
    confidence,
    coverage: coverage.coverage,
    matched: coverage.matched,
    score: confidence + coverage.coverage * 0.2 + Math.min(0.05, coverage.matched.length / 100),
    reason,
    method: 'heuristic',
  }
}

function generatedCitation(
  evidence: SearchEvidence,
  content: string,
  claimTerms: readonly string[],
): ClaimCitation | undefined {
  const window = bestTextWindow(content, claimTerms)
  if (window === undefined || window.text === '') return undefined
  return {
    quote: window.text,
    start: window.start,
    end: window.end,
    locator: evidence.title.trim() || evidence.url || `evidence:${evidence.id}`,
  }
}

/** Collect only citations that survive the shared evidence validator and reproduce their quote exactly. */
export function collectHeuristicCandidates(
  claim: string,
  evidence: readonly SearchEvidence[],
  options: ClaimCitationOptions = {},
): HeuristicCollection {
  const claimTerms = extractTerms(claim)
  const maxEvidence = boundedInteger(options.maxEvidence, 8, 1, 50)
  const minRelevance = options.minRelevance === undefined ? 0.2 : Math.max(0, Math.min(1, options.minRelevance))
  const candidates: ScoredCitation[] = []
  const diagnostics: ClaimAssessment['diagnostics'] = []
  if (claimTerms.length === 0) return { candidates, diagnostics }

  for (const raw of evidence.slice(0, maxEvidence)) {
    const { item, issues } = validateEvidence(raw)
    if (issues.length > 0) {
      diagnostics.push({
        level: 'warn',
        code: 'invalid_evidence_skipped',
        message: `${issues.length} evidence validation issue(s) skipped for ${item.id}`,
        evidenceId: item.id,
      })
    }
    if (item.content === undefined || item.citations.length === 0) continue

    const seen = new Set<string>()
    const before = candidates.length
    for (const citation of item.citations) {
      const normalized = normalizeCitation(item, item.content, citation, claimTerms)
      if (normalized === undefined) continue
      const key = `${normalized.start}:${normalized.end}:${normalized.quote}`
      if (seen.has(key)) continue
      seen.add(key)
      const scored = scoreCitation(item, normalized, claim, claimTerms)
      if (scored !== undefined && scored.coverage >= minRelevance) candidates.push(scored)
    }

    // A broad source citation may not point at the claim. Derive a verifiable sentence/window
    // from the same validated content rather than trusting an unrelated quote.
    if (candidates.length === before) {
      const citation = generatedCitation(item, item.content, claimTerms)
      if (citation !== undefined) {
        const scored = scoreCitation(item, citation, claim, claimTerms)
        if (scored !== undefined && scored.coverage >= minRelevance) candidates.push(scored)
      }
    }
  }

  candidates.sort((a, b) => b.score - a.score || a.evidence.id.localeCompare(b.evidence.id) || a.citation.start - b.citation.start)
  return { candidates, diagnostics }
}

function uniqueEvidenceIds(candidates: readonly ScoredCitation[]): string[] {
  return [...new Set(candidates.map(candidate => candidate.evidence.id))]
}

function selectCandidates(candidates: readonly ScoredCitation[], maxCitations: number): ScoredCitation[] {
  const selected: ScoredCitation[] = []
  const seen = new Set<string>()
  for (const candidate of candidates) {
    const key = `${candidate.evidence.id}:${candidate.citation.start}:${candidate.citation.end}`
    if (seen.has(key)) continue
    seen.add(key)
    selected.push(candidate)
    if (selected.length >= maxCitations) break
  }
  return selected
}

function aggregate(
  claim: string,
  candidates: readonly ScoredCitation[],
  method: ClaimMethod,
  maxCitations: number,
  diagnostics: ClaimAssessment['diagnostics'] = [],
): ClaimAssessment {
  if (candidates.length === 0) {
    return {
      claim,
      label: 'unknown',
      confidence: 0,
      evidenceIds: [],
      citations: [],
      method,
      reasons: ['no verifiable citation was relevant to the claim'],
      diagnostics,
    }
  }

  const support = candidates.filter(candidate => candidate.label === 'support').sort((a, b) => b.score - a.score)
  const refute = candidates.filter(candidate => candidate.label === 'refute').sort((a, b) => b.score - a.score)
  const bestSupport = support[0]
  const bestRefute = refute[0]
  const strongSupport = bestSupport?.confidence ?? 0
  const strongRefute = bestRefute?.confidence ?? 0

  let label: ClaimLabel
  let chosen: ScoredCitation[]
  let confidence: number
  let reason: string

  if (strongSupport >= 0.55 && strongRefute >= 0.55 && Math.abs(strongSupport - strongRefute) <= 0.1) {
    label = 'neutral'
    chosen = selectCandidates([...(bestSupport === undefined ? [] : [bestSupport]), ...(bestRefute === undefined ? [] : [bestRefute]), ...candidates], maxCitations)
    confidence = Math.min(0.49, Math.max(strongSupport, strongRefute))
    reason = 'credible support and refute citations conflict; the claim is not settled'
  } else if (strongRefute > strongSupport + 0.1) {
    label = 'refute'
    chosen = selectCandidates(refute, maxCitations)
    confidence = strongRefute
    reason = bestRefute?.reason ?? 'the best citation contradicts the claim'
  } else if (strongSupport > strongRefute + 0.1) {
    label = 'support'
    chosen = selectCandidates(support, maxCitations)
    confidence = strongSupport
    reason = bestSupport?.reason ?? 'the best citation supports the claim'
  } else {
    label = 'neutral'
    chosen = selectCandidates(candidates, maxCitations)
    confidence = Math.min(0.49, Math.max(...candidates.map(candidate => candidate.confidence)))
    reason = 'relevant evidence exists, but it does not confidently establish or contradict the claim'
  }

  const evidenceIds = uniqueEvidenceIds(chosen)
  if (chosen.length === 0 || evidenceIds.length === 0) {
    return {
      claim,
      label: 'unknown',
      confidence: 0,
      evidenceIds: [],
      citations: [],
      method,
      reasons: ['no citation could be bound to the final judgment'],
      diagnostics,
    }
  }

  if (label === 'support' || label === 'refute') {
    confidence = Math.min(0.98, confidence + Math.max(0, evidenceIds.length - 1) * 0.03)
  }
  const citations = chosen.map(candidate => candidate.citation)
  const reasons = [
    reason,
    ...chosen.slice(0, 3).map(candidate => `${candidate.evidence.id}: ${candidate.reason}`),
  ]

  return {
    claim,
    label,
    confidence: Number(confidence.toFixed(4)),
    evidenceIds,
    citations,
    method,
    reasons,
    diagnostics,
  }
}

export function assessClaimHeuristic(
  claim: string,
  evidence: readonly SearchEvidence[],
  options: ClaimCitationOptions = {},
): ClaimAssessment {
  const { candidates, diagnostics } = collectHeuristicCandidates(claim, evidence, options)
  const maxCitations = boundedInteger(options.maxCitations, 3, 1, 10)
  return aggregate(claim, candidates, 'heuristic', maxCitations, diagnostics)
}
