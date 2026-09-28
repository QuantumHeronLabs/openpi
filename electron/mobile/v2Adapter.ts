import type { MobileRequest } from '../../src/lib/mobile'
import { mobileRequestSchema } from '../../src/lib/mobile'
import type { MobileV2Request } from '../../src/lib/mobile/v2'
import { deterministicGatewayError } from './gatewayError'

/**
 * Compatibility boundary for v2 operations that already have a v1 authority
 * implementation. New v2 operations must receive the native request instead
 * of being added to this adapter.
 */
export function toLegacyMobileRequest(request: MobileV2Request): MobileRequest {
  const payload = request.payload
  if (
    payload.op === 'thread.history' ||
    payload.op === 'thread.mode.set' ||
    payload.op === 'side.create' ||
    payload.op === 'side.send_to_parent' ||
    payload.op.startsWith('attachment.') ||
    (payload.op.startsWith('goal.') && payload.op !== 'goal.answer_input')
  )
    throw deterministicGatewayError(
      'internal_unavailable',
      'This Desktop version does not support that action.'
    )

  const legacyPayload =
    payload.op === 'goal.answer_input'
      ? {
          op: 'run.answer_input' as const,
          answer: payload.answer,
          expectedRunStateVersion: payload.expectedRunStateVersion,
        }
      : payload.op === 'review.comment'
        ? {
            ...payload,
            diffHash: payload.diffHash,
          }
        : payload
  return mobileRequestSchema.parse({
    protocolVersion: 1,
    kind: 'request',
    requestId: request.requestId,
    threadId: request.threadId ?? (payload.op === 'thread.open' ? payload.threadId : undefined),
    expectedEpoch: request.expectedEpoch,
    expectedRevision: request.expectedRevision,
    payload: legacyPayload,
  })
}
