import type { ClaimAssessment, ClaimAssessmentRequest } from './types.js'
import { assessClaimHeuristic } from './heuristic.js'
import { assessClaimWithNli } from './nli.js'

export * from './types.js'
export { assessClaimHeuristic } from './heuristic.js'
export { assessClaimWithNli } from './nli.js'

/**
 * Assess one claim against candidate evidence.
 *
 * The default path is deterministic and explainable. A local NLI endpoint is
 * optional; transport, timeout, schema, or citation failures always fall back
 * to the heuristic rather than producing an ungrounded confident judgment.
 */
export async function assessClaim(request: ClaimAssessmentRequest): Promise<ClaimAssessment> {
  const options = request.options ?? {}
  if (options.nli === undefined) return assessClaimHeuristic(request.claim, request.evidence, options)
  const result = await assessClaimWithNli(request.claim, request.evidence, options, request.signal)
  return result.assessment
}
