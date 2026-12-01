import type { ClaimCitation } from '../citation/types.js'
import type { ProviderDiagnostic, SearchEvidence } from '../types.js'
import { validateEvidence } from '../util.js'
import type { AnswerSentence, AnswerSource } from './types.js'

export interface PreparedEvidence {
  readonly evidence: SearchEvidence
  readonly originalIndex: number
}

export function boundedInteger(value: number | undefined, fallback: number, minimum: number, maximum: number): number {
  if (value === undefined || !Number.isInteger(value)) return fallback
  return Math.max(minimum, Math.min(maximum, value))
}

export function diagnostic(
  level: ProviderDiagnostic['level'],
  code: string,
  message: string,
  metadata?: Readonly<Record<string, unknown>>,
): ProviderDiagnostic {
  return {
    level,
    code,
    message,
    provider: 'answer',
    ...(metadata === undefined ? {} : { metadata }),
  }
}

/** Keep only evidence that survives the shared content/citation validator. */
export function prepareEvidence(
  evidence: readonly SearchEvidence[],
  maxSources: number,
): { items: PreparedEvidence[]; diagnostics: ProviderDiagnostic[] } {
  const items: PreparedEvidence[] = []
  const diagnostics: ProviderDiagnostic[] = []
  for (const [originalIndex, raw] of evidence.entries()) {
    const validated = validateEvidence(raw)
    if (validated.issues.length > 0) {
      diagnostics.push(diagnostic('warn', 'answer_invalid_evidence', validated.issues.map(issue => issue.message).join('; '), {
        evidenceId: raw.id,
        issues: validated.issues,
      }))
    }
    if (validated.item.content === undefined || validated.item.citations.length === 0) continue
    items.push({ evidence: validated.item, originalIndex })
    if (items.length >= maxSources) break
  }
  return { items, diagnostics }
}

export function citationLocator(evidence: SearchEvidence): string {
  return evidence.title.trim() || evidence.url || `evidence:${evidence.id}`
}

export function renderSentence(sentence: AnswerSentence): string {
  const markers = sentence.citationIndices.map(index => `[${index}]`).join('')
  return `${sentence.text.trim()}${markers}`
}

export function renderAnswer(sentences: readonly AnswerSentence[]): string {
  return sentences.map(renderSentence).join('\n')
}

/** Renumber sources by first citation use and keep only cited sources. */
export function collectSources(sentences: readonly AnswerSentence[], prepared: readonly PreparedEvidence[]): AnswerSource[] {
  const byEvidenceId = new Map(prepared.map(item => [item.evidence.id, item.evidence]))
  const order: string[] = []
  const citations = new Map<string, ClaimCitation[]>()
  for (const sentence of sentences) {
    for (const citation of sentence.citations) {
      const evidenceId = sentence.claim.evidenceIds.find(id => {
        const evidence = byEvidenceId.get(id)
        return evidence !== undefined && evidence.content?.slice(citation.start, citation.end) === citation.quote
      })
      if (evidenceId === undefined) continue
      if (!order.includes(evidenceId)) order.push(evidenceId)
      const list = citations.get(evidenceId) ?? []
      if (!list.some(item => item.start === citation.start && item.end === citation.end && item.quote === citation.quote)) list.push(citation)
      citations.set(evidenceId, list)
    }
  }
  return order.map((evidenceId, index) => {
    const evidence = byEvidenceId.get(evidenceId)
    if (evidence === undefined) throw new Error(`answer source missing evidence: ${evidenceId}`)
    return {
      index: index + 1,
      evidenceId,
      title: evidence.title,
      ...(evidence.url === undefined ? {} : { url: evidence.url }),
      provider: evidence.provider,
      kind: evidence.kind,
      citations: citations.get(evidenceId) ?? [],
    }
  })
}

/** Map old source indices to the compact first-use numbering returned by collectSources. */
export function renumberSentences(sentences: readonly AnswerSentence[], sources: readonly AnswerSource[]): AnswerSentence[] {
  const evidenceToIndex = new Map(sources.map(source => [source.evidenceId, source.index]))
  return sentences.map(sentence => ({
    ...sentence,
    citationIndices: sentence.claim.evidenceIds
      .map(id => evidenceToIndex.get(id))
      .filter((value): value is number => value !== undefined),
  }))
}
