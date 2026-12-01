import type { SearchEvidence } from '../types.js'
import type { CitationCounts } from './types.js'

function validCitation(content: string, citation: SearchEvidence['citations'][number]): boolean {
  if (citation.quote.length === 0) return false
  const hasStart = citation.start !== undefined
  const hasEnd = citation.end !== undefined
  if (!hasStart && !hasEnd) return content.includes(citation.quote)
  if (!hasStart || !hasEnd) return false
  if (!Number.isInteger(citation.start) || !Number.isInteger(citation.end)) return false
  if (citation.start < 0 || citation.end < citation.start || citation.end > content.length) return false
  return content.slice(citation.start, citation.end) === citation.quote
}

/** Count verifiable citations without mutating or retaining evidence content. */
export function citationCounts(items: readonly SearchEvidence[]): CitationCounts {
  let total = 0
  let valid = 0
  let evidenceWithCitation = 0
  for (const item of items) {
    const content = item.content ?? ''
    let itemValid = 0
    for (const citation of item.citations ?? []) {
      total += 1
      if (!validCitation(content, citation)) continue
      valid += 1
      itemValid += 1
    }
    if (itemValid > 0) evidenceWithCitation += 1
  }
  return { total, valid, evidenceTotal: items.length, evidenceWithCitation }
}
