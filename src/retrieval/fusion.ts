import type { RetrievalDocument, ScoredDocument } from './types.js'

export interface RrfOptions {
  readonly k?: number
  readonly weights?: readonly number[]
  readonly sourceNames?: readonly string[]
}

export function normalizeScores<T extends RetrievalDocument>(
  items: readonly ScoredDocument<T>[],
): ScoredDocument<T>[] {
  if (items.length === 0) return []
  let minimum = Number.POSITIVE_INFINITY
  let maximum = Number.NEGATIVE_INFINITY
  for (const item of items) {
    if (!Number.isFinite(item.score)) continue
    minimum = Math.min(minimum, item.score)
    maximum = Math.max(maximum, item.score)
  }
  if (!Number.isFinite(minimum) || !Number.isFinite(maximum)) {
    return items.map(item => ({ ...item, normalizedScore: 0 }))
  }
  if (minimum === maximum) return items.map(item => ({ ...item, normalizedScore: 0.5 }))
  return items.map(item => ({
    ...item,
    normalizedScore: Number.isFinite(item.score) ? (item.score - minimum) / (maximum - minimum) : 0,
  }))
}

/**
 * Standard weighted reciprocal-rank fusion. Raw scores are used only to order
 * each source; cross-source combination uses 1 / (k + rank + 1).
 */
export function reciprocalRankFusion<T extends RetrievalDocument>(
  lists: ReadonlyArray<readonly ScoredDocument<T>[]>,
  options: RrfOptions = {},
): ScoredDocument<T>[] {
  const k = options.k ?? 60
  if (!Number.isInteger(k) || k < 0) throw new Error('RRF k must be a non-negative integer')
  if (options.weights !== undefined && options.weights.length !== lists.length) {
    throw new Error('RRF weights must match the number of source lists')
  }
  if (options.sourceNames !== undefined && options.sourceNames.length !== lists.length) {
    throw new Error('RRF sourceNames must match the number of source lists')
  }
  const weights = options.weights ?? lists.map(() => 1)
  if (weights.some(weight => !Number.isFinite(weight) || weight < 0) || weights.reduce((sum, weight) => sum + weight, 0) <= 0) {
    throw new Error('RRF weights must be finite, non-negative, and have a positive sum')
  }

  const fused = new Map<string, { document: T; score: number; sources: Set<string> }>()
  for (const [listIndex, list] of lists.entries()) {
    const weight = weights[listIndex] ?? 0
    if (weight === 0) continue
    const sourceName = options.sourceNames?.[listIndex] ?? `source-${listIndex + 1}`
    const ordered = [...list]
      .filter(item => Number.isFinite(item.score))
      .sort((left, right) => {
        if (left.score !== right.score) return right.score - left.score
        return left.document.id.localeCompare(right.document.id)
      })
    const seen = new Set<string>()
    let rank = 0
    for (const item of ordered) {
      if (seen.has(item.document.id)) continue
      seen.add(item.document.id)
      const contribution = weight / (k + rank + 1)
      const existing = fused.get(item.document.id)
      if (existing === undefined) {
        fused.set(item.document.id, { document: item.document, score: contribution, sources: new Set([sourceName]) })
      } else {
        existing.score += contribution
        existing.sources.add(sourceName)
      }
      rank += 1
    }
  }

  return [...fused.values()]
    .map(item => ({
      document: item.document,
      score: item.score,
      sources: [...item.sources].sort(),
    }))
    .sort((left, right) => {
      if (left.score !== right.score) return right.score - left.score
      return left.document.id.localeCompare(right.document.id)
    })
}
