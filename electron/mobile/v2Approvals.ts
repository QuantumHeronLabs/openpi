import type { MobileV2Request } from '../../src/lib/mobile/v2'
import type { MobileApprovalAuthority, MobileApprovalQueue } from './approval'
import type { MobileApprovalV2Authority } from './approvalV2'
import type { MobileGlobalControl } from './control'
import type { MobileScopeUpgradeAuthority } from './scopeUpgrade'
import type { MobileDevice } from './store'

export interface MobileV2ApprovalDeps {
  getApprovalAuthority: () => MobileApprovalAuthority | null
  getApprovalV2Authority: () => MobileApprovalV2Authority | null
  getScopeUpgradeAuthority: () => MobileScopeUpgradeAuthority | null
  approvals: MobileApprovalQueue
  control: MobileGlobalControl
}

export type MobileV2ApprovalDispatch = { handled: false } | { handled: true; result: unknown }

/** Routes signed approval and scope-upgrade ceremonies away from catalog logic. */
export function dispatchMobileV2Approval(
  deps: MobileV2ApprovalDeps,
  device: MobileDevice,
  request: MobileV2Request,
  connectionId: string
): MobileV2ApprovalDispatch {
  if (request.payload.op === 'approval.key.register') {
    const authority = deps.getApprovalAuthority()
    if (!authority) throw new Error('approval authority unavailable')
    return {
      handled: true,
      result: authority.registerKey(
        device.deviceId,
        request.payload.keyId,
        request.payload.publicKey
      ),
    }
  }
  if (request.payload.op === 'approval.challenge') {
    const authority = deps.getApprovalAuthority()
    if (!authority) throw new Error('approval authority unavailable')
    if (!request.payload.approvalId && !request.payload.operationHash) {
      if (request.payload.decision !== 'approve' || !deps.control.snapshot().paused)
        throw new Error('control resume challenge is not available')
      return {
        handled: true,
        result: authority.challengeControlResume(device.deviceId, deps.control.snapshot().epoch),
      }
    }
    if (!request.payload.approvalId || !request.payload.operationHash)
      throw new Error('approval challenge requires a pending approval')
    return {
      handled: true,
      result: authority.challenge(
        device.deviceId,
        request.payload.approvalId,
        request.payload.operationHash,
        request.payload.decision
      ),
    }
  }
  if (request.payload.op === 'approval.resolve') {
    const authority = deps.getApprovalAuthority()
    if (!authority) throw new Error('approval authority unavailable')
    return { handled: true, result: authority.resolve(device.deviceId, request.payload) }
  }
  if (request.payload.op === 'approval.v2.resolve') {
    const authority = deps.getApprovalV2Authority()
    if (!authority) throw new Error('approval-v2 authority unavailable')
    return {
      handled: true,
      result: authority.resolve(device.deviceId, connectionId, request.payload),
    }
  }
  if (request.payload.op === 'approval.v2.list') {
    const authority = deps.getApprovalV2Authority()
    if (!authority) throw new Error('approval-v2 authority unavailable')
    return { handled: true, result: authority.list(device.deviceId, connectionId) }
  }
  if (request.payload.op === 'approval.v2.challenge') {
    const authority = deps.getApprovalV2Authority()
    if (!authority) throw new Error('approval-v2 authority unavailable')
    return {
      handled: true,
      result: authority.challenge(device.deviceId, connectionId, request.payload),
    }
  }
  if (request.payload.op === 'scope.upgrade.key.register') {
    const authority = deps.getScopeUpgradeAuthority()
    if (!authority) throw new Error('scope upgrade authority unavailable')
    return {
      handled: true,
      result: authority.registerKey(device, request.payload),
    }
  }
  if (request.payload.op === 'scope.upgrade.pending') {
    const authority = deps.getScopeUpgradeAuthority()
    if (!authority) throw new Error('scope upgrade authority unavailable')
    return { handled: true, result: authority.pending(device) }
  }
  if (request.payload.op === 'scope.upgrade.confirm') {
    const authority = deps.getScopeUpgradeAuthority()
    if (!authority) throw new Error('scope upgrade authority unavailable')
    return { handled: true, result: authority.confirm(device, request.payload) }
  }
  return { handled: false }
}
