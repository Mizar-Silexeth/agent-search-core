import type { SearchEvidence } from '../types.js'
import type {
  ClaimAssessment,
  ClaimCitation,
  ClaimCitationOptions,
  ClaimDiagnostic,
  ClaimLabel,
  LocalNliOptions,
  NliPrediction,
} from './types.js'
import {
  assessClaimHeuristic,
  collectHeuristicCandidates,
  type ScoredCitation,
} from './heuristic.js'
import { coverageOf, extractTerms, findExactOccurrences, focusQuote } from './text.js'

interface NliCandidate {
  readonly id: string
  readonly evidenceId: string
  readonly premise: string
  readonly locator: string
}

export interface NliAttemptResult {
  readonly assessment: ClaimAssessment
  readonly usedNli: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function normalizeLabel(value: unknown): ClaimLabel | undefined {
  if (typeof value !== 'string') return undefined
  switch (value.trim().toLowerCase()) {
    case 'support':
    case 'entailment':
    case 'entailed':
      return 'support'
    case 'refute':
    case 'contradiction':
    case 'contradicted':
      return 'refute'
    case 'neutral':
      return 'neutral'
    case 'unknown':
      return 'unknown'
    default:
      return undefined
  }
}

function normalizeConfidence(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined
  const normalized = value > 1 && value <= 100 ? value / 100 : value
  if (normalized < 0 || normalized > 1) return undefined
  return normalized
}

function validateEndpoint(endpoint: string): URL {
  const url = new URL(endpoint)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('NLI endpoint must use http or https')
  if (url.username !== '' || url.password !== '') throw new Error('NLI endpoint must not contain credentials in its URL')
  return url
}

function requestCandidates(candidates: readonly ScoredCitation[], maxCandidates: number): NliCandidate[] {
  return candidates.slice(0, maxCandidates).map(candidate => ({
    id: `${candidate.evidence.id}:${candidate.citation.start}:${candidate.citation.end}`,
    evidenceId: candidate.evidence.id,
    premise: candidate.citation.quote,
    locator: candidate.citation.locator,
  }))
}

function responseRows(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload
  if (!isRecord(payload)) return []
  if (Array.isArray(payload.results)) return payload.results
  if (Array.isArray(payload.predictions)) return payload.predictions
  return []
}

function predictionFromRow(row: unknown): NliPrediction | undefined {
  if (!isRecord(row)) return undefined
  const evidenceId = typeof row.evidenceId === 'string' ? row.evidenceId : undefined
  const id = typeof row.id === 'string' ? row.id : undefined
  if (id === undefined && evidenceId === undefined) return undefined
  const label = normalizeLabel(row.label)
  const confidence = normalizeConfidence(row.confidence ?? row.score)
  if (label === undefined || confidence === undefined) return undefined
  return {
    evidenceId: evidenceId ?? '',
    label,
    confidence,
    ...(typeof row.quote === 'string' ? { quote: row.quote } : {}),
    ...(typeof row.locator === 'string' ? { locator: row.locator } : {}),
    ...(id === undefined ? {} : { id }),
  }
}

function citationFromPrediction(
  prediction: NliPrediction,
  fallback: ScoredCitation,
  claimTerms: readonly string[],
  diagnostics: ClaimDiagnostic[],
): ClaimCitation {
  if (prediction.quote !== undefined && prediction.quote !== '' && fallback.evidence.content !== undefined) {
    const occurrences = findExactOccurrences(fallback.evidence.content, prediction.quote)
    if (occurrences.length > 0) {
      const start = occurrences[0] ?? 0
      const focused = focusQuote(fallback.evidence.content, prediction.quote, start, claimTerms)
      if (focused !== undefined) {
        return {
          quote: focused.text,
          start: focused.start,
          end: focused.end,
          locator: prediction.locator?.trim() || fallback.citation.locator,
        }
      }
    }
    diagnostics.push({
      level: 'warn',
      code: 'nli_quote_invalid',
      message: 'NLI returned a quote that could not be verified; using the heuristic citation instead',
      evidenceId: fallback.evidence.id,
    })
  }
  return fallback.citation
}

function aggregateNli(
  claim: string,
  predictions: readonly ScoredCitation[],
  options: ClaimCitationOptions,
  diagnostics: ClaimDiagnostic[],
): ClaimAssessment {
  // Reuse the heuristic aggregator so conflict handling and evidence binding stay identical.
  const heuristic = assessClaimHeuristic(claim, [], options)
  if (predictions.length === 0) return heuristic
  const support = predictions.filter(item => item.label === 'support').sort((a, b) => b.score - a.score)
  const refute = predictions.filter(item => item.label === 'refute').sort((a, b) => b.score - a.score)
  const bestSupport = support[0]
  const bestRefute = refute[0]
  const supportScore = bestSupport?.confidence ?? 0
  const refuteScore = bestRefute?.confidence ?? 0

  let label: ClaimLabel
  let chosen: ScoredCitation[]
  let confidence: number
  let reason: string
  if (supportScore >= 0.55 && refuteScore >= 0.55 && Math.abs(supportScore - refuteScore) <= 0.1) {
    label = 'neutral'
    chosen = [...(bestSupport === undefined ? [] : [bestSupport]), ...(bestRefute === undefined ? [] : [bestRefute]), ...predictions]
    confidence = Math.min(0.49, Math.max(supportScore, refuteScore))
    reason = 'NLI support and refute predictions conflict; the claim is not settled'
  } else if (refuteScore > supportScore + 0.1) {
    label = 'refute'
    chosen = refute
    confidence = refuteScore
    reason = 'the strongest verified NLI prediction contradicts the claim'
  } else if (supportScore > refuteScore + 0.1) {
    label = 'support'
    chosen = support
    confidence = supportScore
    reason = 'the strongest verified NLI prediction entails the claim'
  } else if (predictions.some(item => item.label === 'neutral')) {
    label = 'neutral'
    chosen = [...predictions]
    confidence = Math.min(0.49, Math.max(...predictions.map(item => item.confidence)))
    reason = 'NLI found relevant evidence but no entailment or contradiction'
  } else {
    label = 'unknown'
    chosen = []
    confidence = 0
    reason = 'NLI returned no usable prediction'
  }

  const maxCitations = options.maxCitations ?? 3
  const selected: ScoredCitation[] = []
  const seen = new Set<string>()
  for (const candidate of chosen) {
    const key = `${candidate.evidence.id}:${candidate.citation.start}:${candidate.citation.end}`
    if (seen.has(key)) continue
    seen.add(key)
    selected.push(candidate)
    if (selected.length >= maxCitations) break
  }
  const evidenceIds = [...new Set(selected.map(item => item.evidence.id))]
  if (selected.length === 0 || evidenceIds.length === 0 || label === 'unknown') {
    return { ...heuristic, method: 'nli', label: 'unknown', confidence: 0, evidenceIds: [], citations: [], reasons: [reason, ...heuristic.reasons], diagnostics }
  }

  return {
    claim,
    label,
    confidence: Number(Math.min(0.98, confidence + Math.max(0, evidenceIds.length - 1) * 0.03).toFixed(4)),
    evidenceIds,
    citations: selected.map(item => item.citation),
    method: 'nli',
    reasons: [reason, ...selected.map(item => `${item.evidence.id}: NLI ${item.label} confidence=${item.confidence.toFixed(3)}`)],
    diagnostics,
  }
}

/** Optional local NLI. Any transport/protocol failure falls back to the heuristic. */
export async function assessClaimWithNli(
  claim: string,
  evidence: readonly SearchEvidence[],
  options: ClaimCitationOptions,
  signal?: AbortSignal,
): Promise<NliAttemptResult> {
  const nli = options.nli
  const heuristic = assessClaimHeuristic(claim, evidence, options)
  if (nli === undefined) return { assessment: heuristic, usedNli: false }

  const diagnostics: ClaimDiagnostic[] = [...heuristic.diagnostics]
  let endpoint: URL
  try {
    endpoint = validateEndpoint(nli.endpoint)
  } catch (error) {
    diagnostics.push({ level: 'warn', code: 'nli_config_invalid', message: error instanceof Error ? error.message : String(error) })
    return { assessment: { ...heuristic, diagnostics }, usedNli: false }
  }

  const claimTerms = extractTerms(claim)
  const { candidates } = collectHeuristicCandidates(claim, evidence, options)
  if (candidates.length === 0 || claimTerms.length === 0) {
    diagnostics.push({ level: 'info', code: 'nli_skipped_no_candidates', message: 'no verifiable candidate citation was available for NLI' })
    return { assessment: { ...heuristic, diagnostics }, usedNli: false }
  }

  const timeoutMs = nli.timeoutMs ?? 1_500
  const minConfidence = nli.minConfidence ?? 0.55
  const maxCandidates = nli.maxCandidates ?? 5
  const body = {
    claim,
    candidates: requestCandidates(candidates, Math.max(1, Math.min(20, Math.floor(maxCandidates)))),
  }

  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort(new Error(`NLI timeout after ${timeoutMs}ms`))
  }, Math.max(1, timeoutMs))
  const onAbort = (): void => controller.abort(signal?.reason)
  if (signal !== undefined) {
    if (signal.aborted) controller.abort(signal.reason)
    else signal.addEventListener('abort', onAbort, { once: true })
  }

  let payload: unknown
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(nli.headers ?? {}) },
      body: JSON.stringify(body),
      signal: controller.signal,
    })
    if (!response.ok) throw new Error(`NLI endpoint returned HTTP ${response.status}`)
    payload = await response.json()
  } catch (error) {
    const code = timedOut ? 'nli_timeout' : signal?.aborted === true ? 'nli_aborted' : 'nli_request_failed'
    diagnostics.push({
      level: 'warn',
      code,
      message: `${error instanceof Error ? error.message : String(error)}; falling back to heuristic`,
    })
    return { assessment: { ...heuristic, diagnostics }, usedNli: false }
  } finally {
    clearTimeout(timer)
    if (signal !== undefined) signal.removeEventListener('abort', onAbort)
  }

  const rows = responseRows(payload)
  if (rows.length === 0) {
    diagnostics.push({ level: 'warn', code: 'nli_invalid_response', message: 'NLI response contained no result rows; falling back to heuristic' })
    return { assessment: { ...heuristic, diagnostics }, usedNli: false }
  }

  const predictions: ScoredCitation[] = []
  for (const row of rows) {
    const prediction = predictionFromRow(row)
    if (prediction === undefined || prediction.label === 'unknown' || prediction.confidence < minConfidence) continue
    const fallback = candidates.find(candidate =>
      (prediction.id !== undefined && `${candidate.evidence.id}:${candidate.citation.start}:${candidate.citation.end}` === prediction.id)
      || (prediction.evidenceId !== '' && candidate.evidence.id === prediction.evidenceId),
    )
    if (fallback === undefined) continue
    const citation = citationFromPrediction(prediction, fallback, claimTerms, diagnostics)
    const coverage = coverageOf(claimTerms, citation.quote)
    if (coverage.coverage <= 0) continue
    predictions.push({
      evidence: fallback.evidence,
      citation,
      label: prediction.label,
      confidence: prediction.confidence,
      coverage: coverage.coverage,
      matched: coverage.matched,
      score: prediction.confidence + coverage.coverage * 0.2,
      reason: `NLI ${prediction.label} confidence=${prediction.confidence.toFixed(3)}`,
      method: 'nli',
    })
  }

  if (predictions.length === 0) {
    diagnostics.push({ level: 'warn', code: 'nli_no_usable_predictions', message: 'NLI predictions were invalid, below threshold, or unbound to evidence; falling back to heuristic' })
    return { assessment: { ...heuristic, diagnostics }, usedNli: false }
  }

  diagnostics.push({ level: 'info', code: 'nli_used', message: `accepted ${predictions.length} verified NLI prediction(s)` })
  return { assessment: aggregateNli(claim, predictions, options, diagnostics), usedNli: true }
}
