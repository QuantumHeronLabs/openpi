import type { MobileEnvelope, MobileErrorCode } from '../../src/lib/mobile'
import type { MobileV2Request } from '../../src/lib/mobile/v2'
import type { GatewayRequestLedger } from './gatewayError'
import type { MobileGatewayDeps, MobileGatewaySession } from './gatewaySupport'
import type { MobileDevice } from './store'

interface PendingRecoveryDeps {
  recover?: MobileGatewayDeps['recoverV2Request']
  ledger: GatewayRequestLedger
  device: MobileDevice
  request: MobileV2Request
  session: MobileGatewaySession
  response: (payload: unknown) => MobileEnvelope
  error: (code: MobileErrorCode, message: string) => MobileEnvelope
}

type DedicatedRecoveryDeps = Omit<PendingRecoveryDeps, 'ledger'>

/** Replays proven durable results and safely settles only explicitly supported pending save frames. */
export async function recoverPendingV2Request(
  deps: PendingRecoveryDeps
): Promise<MobileEnvelope | null> {
  if (!deps.recover) return null
  const recovery = await deps.recover(deps.device, deps.request, deps.session)
  if (recovery.kind === 'none') return null
  if (recovery.kind === 'response') {
    const envelope = deps.response(recovery.payload)
    deps.ledger.completeRequest(deps.device.deviceId, deps.request.requestId, envelope)
    return envelope
  }
  if (recovery.kind === 'unknown') {
    const envelope = deps.error(
      'request_outcome_unknown',
      'Desktop could not confirm the save result. Do not retry automatically.'
    )
    deps.ledger.markRequestUncertain(deps.device.deviceId, deps.request.requestId)
    return envelope
  }
  const envelope = deps.error(recovery.code, recovery.message)
  deps.ledger.completeRequest(deps.device.deviceId, deps.request.requestId, envelope)
  return envelope
}

/**
 * Dedicated mutations own their request binding and intentionally bypass the
 * generic ledger. Probe their receipt before dispatching so a restarted
 * pending mutation is reported as unknown rather than indefinitely live.
 */
export async function recoverDedicatedV2Request(
  deps: DedicatedRecoveryDeps
): Promise<MobileEnvelope | null> {
  if (!deps.recover) return null
  const recovery = await deps.recover(deps.device, deps.request, deps.session)
  if (recovery.kind === 'none') return null
  if (recovery.kind === 'response') return deps.response(recovery.payload)
  if (recovery.kind === 'unknown')
    return deps.error(
      'request_outcome_unknown',
      'Desktop could not confirm the Git change result. Do not retry automatically.'
    )
  return deps.error(recovery.code, recovery.message)
}
