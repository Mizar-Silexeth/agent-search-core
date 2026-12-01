import { boundedInteger, diagnostic, prepareEvidence } from './core.js'
import { deterministicAnswer } from './deterministic.js'
import { AnswerLlmError, llmAnswer } from './llm.js'
import type { AnswerChunk, AnswerEngine, AnswerRequest, AnswerResult } from './types.js'

export class SearchAnswerEngine implements AnswerEngine {
  async answer(request: AnswerRequest): Promise<AnswerResult> {
    if (typeof request.question !== 'string' || request.question.trim() === '') {
      throw new Error('answer question must be a non-empty string')
    }
    const maxSources = boundedInteger(request.options?.maxSources, 6, 1, 20)
    const prepared = prepareEvidence(request.evidence, maxSources)
    const diagnostics = [...prepared.diagnostics]
    if (prepared.items.length === 0) {
      diagnostics.push(diagnostic('info', 'answer_no_evidence', 'no evidence item contained verifiable content and citations'))
      return deterministicAnswer(request, [], diagnostics)
    }

    if (request.options?.llm !== undefined) {
      try {
        return await llmAnswer(request, prepared.items, diagnostics)
      } catch (error) {
        if (request.signal?.aborted === true) throw request.signal.reason
        const code = error instanceof AnswerLlmError ? error.code : 'unavailable'
        diagnostics.push(diagnostic('warn', 'answer_llm_fallback', 'LLM answer failed validation; returned the deterministic extractive answer', {
          cause: code,
          retryable: error instanceof AnswerLlmError ? error.retryable : false,
        }))
      }
    }
    return deterministicAnswer(request, prepared.items, diagnostics)
  }

  async *stream(request: AnswerRequest): AsyncIterable<AnswerChunk> {
    yield { type: 'status', message: 'Answering from verified evidence' }
    const result = await this.answer(request)
    for (const item of result.diagnostics) yield { type: 'diagnostic', diagnostic: item }
    for (const sentence of result.sentences) yield { type: 'sentence', sentence }
    yield { type: 'sources', sources: result.sources }
    yield { type: 'done', result }
  }
}

export async function answerQuestion(request: AnswerRequest): Promise<AnswerResult> {
  return new SearchAnswerEngine().answer(request)
}

export async function* streamAnswer(request: AnswerRequest): AsyncIterable<AnswerChunk> {
  yield* new SearchAnswerEngine().stream(request)
}
