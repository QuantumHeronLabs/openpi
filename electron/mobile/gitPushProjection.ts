import { createHash } from 'node:crypto'
import type { MobileGitPushReceipt, MobileV2RequestPayload } from '../../src/lib/mobile/v2'
import { mobileGitPushReceiptSchema } from '../../src/lib/mobile/v2'
import type { MobileGitPushTarget } from './gitPushExec'
import type { MobileGitPushReceipt as StoredPushReceipt } from './gitPushStore'
import type { MobileDevice } from './store'

export type MobileGitPushRequest = Extract<MobileV2RequestPayload, { op: 'git.push' }>

export function pushBinding(
  device: MobileDevice,
  requestId: string,
  payload: MobileGitPushRequest,
  target: Pick<MobileGitPushTarget, 'branch' | 'commitId'>
) {
  return {
    deviceId: device.deviceId,
    requestId,
    projectId: payload.projectId,
    expectedStatusRevision: payload.expectedStatusRevision,
    branch: target.branch,
    commitId: target.commitId,
  }
}

export function projectMobileGitPushReceipt(receipt: StoredPushReceipt): MobileGitPushReceipt {
  switch (receipt.state) {
    case 'awaiting_approval':
      if (receipt.approvalId && receipt.expiresAt)
        return mobileGitPushReceiptSchema.parse({
          state: receipt.state,
          receiptId: receipt.pushId,
          projectId: receipt.projectId,
          branch: receipt.branch,
          commitId: receipt.commitId,
          approvalId: receipt.approvalId,
          expiresAt: receipt.expiresAt,
        })
      break
    case 'completed':
      if (receipt.pushedAt)
        return mobileGitPushReceiptSchema.parse({
          state: receipt.state,
          receiptId: receipt.pushId,
          projectId: receipt.projectId,
          branch: receipt.branch,
          commitId: receipt.commitId,
          pushedAt: receipt.pushedAt,
        })
      break
    case 'rejected':
      return mobileGitPushReceiptSchema.parse({
        state: receipt.state,
        receiptId: receipt.pushId,
        projectId: receipt.projectId,
        branch: receipt.branch,
        commitId: receipt.commitId,
      })
    case 'denied':
      return mobileGitPushReceiptSchema.parse({
        state: receipt.state,
        receiptId: receipt.pushId,
        projectId: receipt.projectId,
      })
    case 'executing':
    case 'unknown':
      break
    default: {
      const _exhaustive: never = receipt.state
      return _exhaustive
    }
  }
  return mobileGitPushReceiptSchema.parse({
    state: 'unknown',
    receiptId: receipt.pushId,
    projectId: receipt.projectId,
  })
}

export function sameMobileGitPushTarget(
  left: MobileGitPushTarget,
  right: MobileGitPushTarget
): boolean {
  return (
    left.branch === right.branch &&
    left.commitId === right.commitId &&
    left.localRef === right.localRef &&
    left.remote === right.remote &&
    left.remoteRef === right.remoteRef
  )
}

export function mobileGitPushOperationHash(
  receiptId: string,
  payload: MobileGitPushRequest,
  target: MobileGitPushTarget
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        'openpi-mobile-git-push-v1',
        receiptId,
        payload.projectId,
        payload.expectedStatusRevision,
        target.branch,
        target.commitId,
      ])
    )
    .digest('hex')
}
