import { createHash } from 'node:crypto'
import type { EvidenceCitation, SearchEvidence } from './types.js'

const TRACKING_PARAMS = new Set([
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
  'fbclid', 'gclid', 'mc_cid', 'mc_eid', 'ref', 'source',
])

const RRF_K = 60

export interface EvidenceValidationIssue {
  readonly code: 'content_without_valid_citation' | 'invalid_citation' | 'citations_without_content'
  readonly message: string
}

export interface EvidenceValidationResult {
  readonly item: SearchEvidence
  readonly issues: readonly EvidenceValidationIssue[]
}

export function stableId(provider: string, locator: string): string {
  return createHash('sha256').update(`${provider}\u0000${locator}`).digest('hex').slice(0, 24)
}

export function canonicalUrl(value: string): string | undefined {
  try {
    const url = new URL(value)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined
    for (const key of [...url.searchParams.keys()]) {
      if (TRACKING_PARAMS.has(key.toLowerCase())) url.searchParams.delete(key)
    }
    url.hash = ''
    url.hostname = url.hostname.toLowerCase()
    return url.toString()
  } catch {
    return undefined
  }
}

/** Dedupe identity includes kind: a repository page and a docs page are not the same evidence. */
export function evidenceKey(item: SearchEvidence): string {
  const url = item.url === undefined ? undefined : canonicalUrl(item.url)
  if (url !== undefined) return `url:${item.kind}:${url}`
  return `text:${item.kind}:${item.title.toLowerCase()}::${item.snippet.toLowerCase().slice(0, 160)}`
}

function citationMatches(content: string, citation: EvidenceCitation): boolean {
  if (citation.quote.length === 0) return false
  const hasStart = citation.start !== undefined
  const hasEnd = citation.end !== undefined
  if (!hasStart && !hasEnd) return content.includes(citation.quote)
  if (!hasStart || !hasEnd) return false
  if (!Number.isInteger(citation.start) || !Number.isInteger(citation.end)) return false
  if (citation.start < 0 || citation.end < citation.start || citation.end > content.length) return false
  return content.slice(citation.start, citation.end) === citation.quote
}

/**
 * Validate the evidence invariant at the core boundary.
 * - content must have at least one verifiable citation;
 * - offset citations must reproduce the quote exactly;
 * - citation-only records without content are stripped rather than trusted.
 */
export function validateEvidence(item: SearchEvidence): EvidenceValidationResult {
  const issues: EvidenceValidationIssue[] = []
  if (item.content === undefined) {
    if (item.citations.length > 0) {
      issues.push({ code: 'citations_without_content', message: 'citations were removed because the item has no content' })
      return { item: { ...item, citations: [] }, issues }
    }
    return { item, issues }
  }

  const valid = item.citations.filter(citation => citationMatches(item.content ?? '', citation))
  if (valid.length !== item.citations.length) {
    issues.push({
      code: 'invalid_citation',
      message: `${item.citations.length - valid.length} citation(s) did not match the selected content`,
    })
  }
  if (valid.length === 0) {
    issues.push({ code: 'content_without_valid_citation', message: 'content was removed because no citation could verify it' })
    const { content: _content, ...rest } = item
    return { item: { ...rest, citations: [] }, issues }
  }
  return { item: { ...item, citations: valid }, issues }
}

function compareEvidence(a: SearchEvidence, b: SearchEvidence): number {
  const aVerified = a.content !== undefined && a.citations.length > 0 ? 1 : 0
  const bVerified = b.content !== undefined && b.citations.length > 0 ? 1 : 0
  if (aVerified !== bVerified) return bVerified - aVerified
  const aContent = a.content?.length ?? 0
  const bContent = b.content?.length ?? 0
  if (aContent !== bContent) return bContent - aContent
  if (a.snippet.length !== b.snippet.length) return b.snippet.length - a.snippet.length
  if (a.score !== b.score) return b.score - a.score
  return a.title.localeCompare(b.title)
}

/**
 * Deduplicate without ever mixing content and citations from different sources.
 * The winning item is selected atomically; only provider metadata is unioned.
 */
export function dedupeEvidence(items: readonly SearchEvidence[]): SearchEvidence[] {
  const groups = new Map<string, SearchEvidence[]>()
  for (const raw of items) {
    const { item } = validateEvidence(raw)
    const key = evidenceKey(item)
    const group = groups.get(key)
    if (group === undefined) groups.set(key, [item])
    else group.push(item)
  }

  const deduped: SearchEvidence[] = []
  for (const group of groups.values()) {
    const sorted = [...group].sort(compareEvidence)
    const winner = sorted[0]
    if (winner === undefined) continue
    if (sorted.length === 1) {
      deduped.push(winner)
      continue
    }
    const providers = [...new Set(sorted.map(item => item.provider))]
    deduped.push({
      ...winner,
      metadata: { ...winner.metadata, providers },
    })
  }
  return deduped
}

function timeValue(item: SearchEvidence): number {
  if (item.publishedAt === undefined) return 0
  const value = Date.parse(item.publishedAt)
  return Number.isFinite(value) ? value : 0
}

/**
 * Reciprocal-rank fusion. Raw provider scores are used only to order items
 * inside one provider; cross-provider ordering uses RRF so low-scale providers
 * are not starved by GitHub/security score ranges.
 */
export function rankEvidence(items: readonly SearchEvidence[]): SearchEvidence[] {
  const byProvider = new Map<string, SearchEvidence[]>()
  for (const item of items) {
    const group = byProvider.get(item.provider)
    if (group === undefined) byProvider.set(item.provider, [item])
    else group.push(item)
  }

  const fused = new Map<SearchEvidence, number>()
  for (const group of byProvider.values()) {
    const ordered = [...group].sort((a, b) => {
      if (a.score !== b.score) return b.score - a.score
      const time = timeValue(b) - timeValue(a)
      if (time !== 0) return time
      return a.title.localeCompare(b.title)
    })
    for (const [index, item] of ordered.entries()) {
      fused.set(item, (fused.get(item) ?? 0) + 1 / (RRF_K + index + 1))
    }
  }

  return [...items].sort((a, b) => {
    const score = (fused.get(b) ?? 0) - (fused.get(a) ?? 0)
    if (score !== 0) return score
    const time = timeValue(b) - timeValue(a)
    if (time !== 0) return time
    return a.title.localeCompare(b.title)
  })
}

export function itemChars(item: SearchEvidence): number {
  return item.title.length + (item.url?.length ?? 0) + item.snippet.length + (item.content?.length ?? 0)
}

/** Apply a hard character budget without ever returning an item larger than the budget. */
export function applyCharBudget(items: readonly SearchEvidence[], maxChars: number): { items: SearchEvidence[]; truncated: boolean } {
  const budget = Number.isFinite(maxChars) ? Math.max(0, Math.floor(maxChars)) : 0
  if (budget === 0) return { items: [], truncated: items.length > 0 }

  let remaining = budget
  const kept: SearchEvidence[] = []
  let truncated = false
  for (const item of items) {
    const size = itemChars(item)
    if (size <= remaining) {
      kept.push(item)
      remaining -= size
      continue
    }

    truncated = true
    if (kept.length > 0) break
    const fixed = item.title.length + (item.url?.length ?? 0)
    if (fixed >= budget) break
    const snippetRoom = budget - fixed
    const { content: _content, ...rest } = item
    kept.push({
      ...rest,
      snippet: snippetRoom > 0 ? item.snippet.slice(0, snippetRoom) : '',
      citations: [],
    })
    break
  }
  return { items: kept, truncated }
}
