import type { ClaimAssessment, ClaimCitation, ClaimCitationOptions } from '../citation/types.js'
import type { ProviderDiagnostic, SearchEvidence, SearchKind } from '../types.js'

export interface AnswerSource {
  /** One-based citation index used by [n] markers. */
  readonly index: number
  readonly evidenceId: string
  readonly title: string
  readonly url?: string
  readonly provider: string
  readonly kind: SearchKind
  readonly citations: readonly ClaimCitation[]
}

export interface AnswerSentence {
  /** Sentence text without the trailing [n] markers. */
  readonly text: string
  readonly citationIndices: readonly number[]
  readonly citations: readonly ClaimCitation[]
  readonly claim: ClaimAssessment
}

export interface AnswerResult {
  readonly question: string
  readonly answer: string
  readonly sentences: readonly AnswerSentence[]
  readonly sources: readonly AnswerSource[]
  readonly claims: readonly ClaimAssessment[]
  readonly diagnostics: readonly ProviderDiagnostic[]
  readonly strategy: 'deterministic' | 'llm'
  readonly truncated: boolean
}

export interface LocalAnswerLlmOptions {
  /** OpenAI-compatible base URL or full /chat/completions URL. */
  readonly endpoint: string
  readonly model: string
  readonly apiKey?: string
  readonly headers?: Readonly<Record<string, string>>
  readonly timeoutMs?: number
  readonly maxResponseBytes?: number
  readonly fetchImpl?: typeof fetch
}

export interface AnswerOptions {
  /** Maximum evidence sources considered. Default: 6. */
  readonly maxSources?: number
  /** Maximum answer sentences. Default: 6. */
  readonly maxSentences?: number
  /** Maximum rendered answer characters. Default: 2400. */
  readonly maxChars?: number
  /** Options forwarded to assessClaim. */
  readonly claim?: ClaimCitationOptions
  /** Optional local OpenAI-compatible answer writer. */
  readonly llm?: LocalAnswerLlmOptions
}

export interface AnswerRequest {
  readonly question: string
  readonly evidence: readonly SearchEvidence[]
  readonly options?: AnswerOptions
  readonly signal?: AbortSignal
}

export type AnswerChunk =
  | { readonly type: 'status'; readonly message: string }
  | { readonly type: 'diagnostic'; readonly diagnostic: ProviderDiagnostic }
  | { readonly type: 'sentence'; readonly sentence: AnswerSentence }
  | { readonly type: 'sources'; readonly sources: readonly AnswerSource[] }
  | { readonly type: 'done'; readonly result: AnswerResult }

export interface AnswerEngine {
  answer(request: AnswerRequest): Promise<AnswerResult>
  stream(request: AnswerRequest): AsyncIterable<AnswerChunk>
}

/** JSON Schema sent to the local writer and enforced again after parsing. */
export const ANSWER_PLAN_SCHEMA = {
  type: 'object',
  properties: {
    sentences: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          text: { type: 'string' },
          citations: { type: 'array', items: { type: 'integer', minimum: 1 } },
        },
        required: ['text', 'citations'],
        additionalProperties: false,
      },
    },
  },
  required: ['sentences'],
  additionalProperties: false,
} as const
