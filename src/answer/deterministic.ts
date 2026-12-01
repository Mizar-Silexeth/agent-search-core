import { assessClaim } from '../citation/index.js'
import type { ClaimAssessment, ClaimCitation, ClaimCitationOptions } from '../citation/types.js'
import { coverageOf, extractTerms, sentenceRanges } from '../citation/text.js'
import type { ProviderDiagnostic, SearchEvidence } from '../types.js'
import {
  boundedInteger,
  citationLocator,
  collectSources,
  diagnostic,
  renderAnswer,
  renumberSentences,
  type PreparedEvidence,
} from './core.js'
import type { AnswerOptions, AnswerRequest, AnswerResult, AnswerSentence } from './types.js'

interface Candidate {
  readonly evidence: SearchEvidence
  readonly evidenceOrder: number
  readonly text: string
  readonly citation: ClaimCitation
  readonly assessment: ClaimAssessment
  readonly score: number
}

async function collectCandidates(
  question: string,
  prepared: readonly PreparedEvidence[],
  options: AnswerOptions,
  signal: AbortSignal | undefined,
): Promise<Candidate[]> {
  const terms = extractTerms(question)
  if (terms.length === 0) return []
  const candidates: Candidate[] = []
  for (const [evidenceOrder, item] of prepared.entries()) {
    const content = item.evidence.content
    if (content === undefined) continue
    for (const range of sentenceRanges(content)) {
      const coverage = coverageOf(terms, range.text).coverage
      if (coverage <= 0) continue
      const citation: ClaimCitation = {
        quote: range.text,
        start: range.start,
        end: range.end,
        locator: citationLocator(item.evidence),
      }
      const assessment = await assessClaim({
        claim: range.text,
        evidence: [item.evidence],
        options: { ...(options.claim ?? {}), maxCitations: 1 },
        ...(signal === undefined ? {} : { signal }),
      })
      if (assessment.label === 'unknown' || assessment.label === 'refute' || assessment.citations.length === 0) continue
      candidates.push({
        evidence: item.evidence,
        evidenceOrder,
        text: range.text,
        citation,
        assessment,
        score: coverage + (assessment.label === 'support' ? 0.5 : 0) + Math.min(0.05, range.text.length / 5000),
      })
    }
  }
  return candidates.sort((a, b) =>
    b.score - a.score
    || a.evidenceOrder - b.evidenceOrder
    || (a.citation.start - b.citation.start),
  )
}

export async function deterministicAnswer(
  request: AnswerRequest,
  prepared: readonly PreparedEvidence[],
  diagnostics: ProviderDiagnostic[],
): Promise<AnswerResult> {
  const options = request.options ?? {}
  const maxSentences = boundedInteger(options.maxSentences, 6, 1, 20)
  const maxSources = boundedInteger(options.maxSources, 6, 1, 20)
  const maxChars = boundedInteger(options.maxChars, 2_400, 1, 20_000)
  const signal = request.signal
  const candidates = await collectCandidates(request.question, prepared, options, signal)
  if (candidates.length === 0) {
    diagnostics.push(diagnostic('info', 'answer_no_relevant_sentence', 'no evidence sentence was relevant enough to answer the question'))
    return {
      question: request.question,
      answer: '',
      sentences: [],
      sources: [],
      claims: [],
      diagnostics,
      strategy: 'deterministic',
      truncated: false,
    }
  }

  const selected: Candidate[] = []
  const usedEvidence = new Set<string>()
  const seenText = new Set<string>()
  let chars = 0
  let truncated = candidates.length > maxSentences
  for (const candidate of candidates) {
    if (selected.length >= maxSentences) { truncated = true; break }
    if (usedEvidence.size >= maxSources && !usedEvidence.has(candidate.evidence.id)) { truncated = true; continue }
    const key = candidate.text.toLowerCase()
    if (seenText.has(key)) continue
    const estimated = candidate.text.length + 8
    if (chars + estimated > maxChars) { truncated = true; continue }
    seenText.add(key)
    usedEvidence.add(candidate.evidence.id)
    chars += estimated
    selected.push(candidate)
  }

  const initialSentences: AnswerSentence[] = selected.map(candidate => ({
    text: candidate.text,
    citationIndices: [],
    citations: candidate.assessment.citations,
    claim: candidate.assessment,
  }))
  const sources = collectSources(initialSentences, prepared)
  const sentences = renumberSentences(initialSentences, sources)
  return {
    question: request.question,
    answer: renderAnswer(sentences),
    sentences,
    sources,
    claims: sentences.map(sentence => sentence.claim),
    diagnostics,
    strategy: 'deterministic',
    truncated,
  }
}
