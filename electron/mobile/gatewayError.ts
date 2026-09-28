import { ZodError } from 'zod'
import { type MobileEnvelope, type MobileErrorCode, mobileErrorSchema } from '../../src/lib/mobile'

export type GatewayDispatchOutcome = 'deterministic' | 'uncertain'

/**
 * A dispatch failure with a safe mobile-facing code and a known retry outcome.
 * Unknown failures stay uncertain so callers do not replay a possible mutation.
 */
export class GatewayDispatchError extends Error {
  constructor(
    readonly code: MobileErrorCode,
    readonly safeMessage: string,
    readonly outcome: GatewayDispatchOutcome
  ) {
    super(safeMessage)
    this.name = 'GatewayDispatchError'
  }
}

export interface GatewayRequestLedger {
  completeRequest: (deviceId: string, requestId: string, response: MobileEnvelope) => void
  markRequestUncertain: (deviceId: string, requestId: string) => void
}

export interface GatewayFailureSettlement {
  envelope: MobileEnvelope
  replayable: boolean
}

export function deterministicGatewayError(
  code: MobileErrorCode,
  safeMessage: string
): GatewayDispatchError {
  return new GatewayDispatchError(code, safeMessage, 'deterministic')
}

/** A possible external mutation occurred, so callers must not replay automatically. */
export function uncertainGatewayError(
  code: MobileErrorCode,
  safeMessage: string
): GatewayDispatchError {
  return new GatewayDispatchError(code, safeMessage, 'uncertain')
}

export function classifyGatewayDispatchError(error: unknown): GatewayDispatchError {
  if (error instanceof GatewayDispatchError) return error
  if (error instanceof ZodError)
    return deterministicGatewayError('invalid_request', 'Request failed protocol validation.')

  const message = error instanceof Error ? error.message.toLocaleLowerCase() : ''
  if (message.includes('invalid request') || message.includes('invalid approval public key'))
    return deterministicGatewayError('invalid_request', 'Request is invalid.')
  if (message.includes('stale run'))
    return deterministicGatewayError(
      'stale_run',
      'The run changed on Desktop. Refresh and try again.'
    )
  if (message.includes('stale'))
    return deterministicGatewayError(
      'stale_thread',
      'The chat changed on Desktop. Refresh and try again.'
    )
  if (message.includes('capacity'))
    return deterministicGatewayError(
      'worker_capacity',
      'Desktop is at chat capacity. Try again shortly.'
    )
  if (message.includes('approval'))
    return deterministicGatewayError(
      'desktop_approval_required',
      'Desktop approval is required before this action can continue.'
    )
  if (
    message.includes('thread unavailable') ||
    message.includes('review item unavailable') ||
    message.includes('chat is unavailable')
  )
    return deterministicGatewayError('thread_unavailable', 'This chat is no longer available.')
  if (
    message.includes('attachment') ||
    message.includes('chat title') ||
    message.includes('line range') ||
    message.includes('review changed')
  )
    return deterministicGatewayError(
      'invalid_request',
      'Request is no longer valid. Refresh and try again.'
    )
  if (
    message.includes('thread mode unavailable') ||
    message.includes('goal pause unavailable') ||
    message.includes('goal resume unavailable') ||
    message.includes('goal review changes unavailable') ||
    message.includes('side chat unavailable') ||
    message.includes('side handoff unavailable') ||
    message.includes('goal unavailable') ||
    message.includes('operation unavailable') ||
    message.includes('thread management unavailable') ||
    message.includes('active chats must be archived') ||
    message.includes('can only change while') ||
    message.includes('is currently available for') ||
    message.includes('is available while') ||
    message.includes('model and thinking selection is available') ||
    message.includes('control resume challenge')
  )
    return deterministicGatewayError(
      'invalid_request',
      'Requested action is unavailable. Refresh and try again.'
    )
  if (
    message === 'internal unavailable' ||
    message === 'mobile store unavailable' ||
    message.includes('authority unavailable') ||
    message.includes('run manager unavailable')
  )
    return deterministicGatewayError('internal_unavailable', 'Desktop is temporarily unavailable.')

  return new GatewayDispatchError(
    'internal_unavailable',
    'Desktop could not confirm the result. Do not retry automatically.',
    'uncertain'
  )
}

/** Stores deterministic failures as regular deduplicated envelopes. */
export function settleGatewayDispatchFailure(
  ledger: GatewayRequestLedger,
  options: {
    deviceId: string
    requestId: string
    protocolVersion: 1 | 2
    serverInstanceId: string
    error: unknown
  }
): GatewayFailureSettlement {
  const failure = classifyGatewayDispatchError(options.error)
  const envelope: MobileEnvelope = {
    protocolVersion: options.protocolVersion,
    kind: 'error',
    requestId: options.requestId,
    serverInstanceId: options.serverInstanceId,
    payload: mobileErrorSchema.parse({ code: failure.code, message: failure.safeMessage }),
  }
  if (failure.outcome === 'deterministic') {
    ledger.completeRequest(options.deviceId, options.requestId, envelope)
    return { envelope, replayable: true }
  }
  ledger.markRequestUncertain(options.deviceId, options.requestId)
  return { envelope, replayable: false }
}
