import type { ResearchRetriever } from '../research/types.js'
import type { SearchEvidence } from '../types.js'
import type { HybridRetriever } from './hybrid.js'
import type { RetrievalDocument } from './types.js'

export type EvidenceMapper<T extends RetrievalDocument> = (
  document: T,
  score: number,
  sources?: readonly string[],
) => SearchEvidence

/**
 * Bridge the generic scored-document retrieval API to the research loop's
 * SearchEvidence contract. The mapper belongs at this boundary so research
 * core does not need to know every retrieval document shape.
 */
export function hybridRetrieverToResearch<T extends RetrievalDocument>(
  retriever: HybridRetriever<T>,
  toEvidence: EvidenceMapper<T>,
): ResearchRetriever {
  return {
    async retrieve(query, context) {
      const result = await retriever.search(query.text, { signal: context.signal })
      return {
        items: result.items.map(item => toEvidence(item.document, item.score, item.sources)),
        diagnostics: result.diagnostics,
      }
    },
  }
}
