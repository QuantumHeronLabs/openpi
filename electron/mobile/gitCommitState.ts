import { createHash } from 'node:crypto'
import {
  type MobileGitCommitReceipt,
  type MobileGitCommitRequest,
  mobileGitCommitReceiptSchema,
} from '../../src/lib/mobile/v2'
import type { MobileGitCommitReview } from './gitCommitReview'
import type {
  MobileGitCommitBinding,
  MobileGitCommitRegistry,
  MobileGitCommitReceipt as StoredCommitReceipt,
} from './gitCommitStore'
import type { MobileDevice } from './store'

export interface MobileGitCommitPermit {
  deviceId: string
  generation: number
}

/** Process-local revocation fence for approval-bound commit work. */
export class MobileGitCommitFence {
  private readonly generations = new Map<string, number>()

  constructor(private readonly getDevice: (deviceId: string) => MobileDevice | null) {}

  capture(device: MobileDevice): MobileGitCommitPermit | null {
    if (!hasCommitScope(this.getDevice(device.deviceId))) return null
    return { deviceId: device.deviceId, generation: this.generation(device.deviceId) }
  }

  allows(permit: MobileGitCommitPermit): boolean {
    return (
      hasCommitScope(this.getDevice(permit.deviceId)) &&
      this.generation(permit.deviceId) === permit.generation
    )
  }

  clear(deviceId: string): void {
    this.generations.set(deviceId, this.generation(deviceId) + 1)
  }

  private generation(deviceId: string): number {
    return this.generations.get(deviceId) ?? 0
  }
}

export function mobileGitCommitBinding(
  device: MobileDevice,
  payload: MobileGitCommitRequest,
  requestId: string
): MobileGitCommitBinding {
  return {
    deviceId: device.deviceId,
    requestId,
    projectId: payload.projectId,
    expectedStatusRevision: payload.expectedStatusRevision,
    stagedSetDigest: payload.expectedStagedSetDigest,
    changeIds: payload.changeIds,
    messageHash: createHash('sha256').update(payload.message, 'utf8').digest('hex'),
  }
}

export function projectMobileGitCommitReceipt(
  receipt: StoredCommitReceipt
): MobileGitCommitReceipt {
  switch (receipt.state) {
    case 'awaiting_approval':
      if (receipt.approvalId && receipt.expiresAt)
        return mobileGitCommitReceiptSchema.parse({
          state: 'awaiting_approval',
          receiptId: receipt.commitId,
          projectId: receipt.projectId,
          approvalId: receipt.approvalId,
          expiresAt: receipt.expiresAt,
        })
      break
    case 'completed':
      if (receipt.result)
        return mobileGitCommitReceiptSchema.parse({ state: 'completed', ...receipt.result })
      break
    case 'denied':
      return mobileGitCommitReceiptSchema.parse({
        state: 'denied',
        receiptId: receipt.commitId,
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
  return mobileGitCommitReceiptSchema.parse({
    state: 'unknown',
    receiptId: receipt.commitId,
    projectId: receipt.projectId,
  })
}

export function projectCurrentMobileGitCommitReceipt(
  registry: MobileGitCommitRegistry,
  receipt: StoredCommitReceipt,
  active: boolean
): MobileGitCommitReceipt {
  if (receipt.state === 'awaiting_approval' && !active) {
    markMobileGitCommitUnknown(registry, receipt.commitId)
    return projectMobileGitCommitReceipt({ ...receipt, state: 'unknown' })
  }
  return projectMobileGitCommitReceipt(receipt)
}

export function markMobileGitCommitUnknown(
  registry: MobileGitCommitRegistry,
  commitId: string
): void {
  try {
    registry.markUnknown(commitId)
  } catch {
    // After a possible commit boundary, receipt persistence failure must not invite a replay.
  }
}

export function mobileGitCommitOperationHash(
  receiptId: string,
  binding: MobileGitCommitBinding,
  review: MobileGitCommitReview
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        'openpi-mobile-git-commit-v1',
        receiptId,
        binding.projectId,
        review.snapshot.branch,
        review.snapshot.head,
        review.snapshot.isDetached,
        binding.expectedStatusRevision,
        binding.stagedSetDigest,
        [...binding.changeIds].sort(),
        binding.messageHash,
      ])
    )
    .digest('hex')
}

function hasCommitScope(device: MobileDevice | null): device is MobileDevice {
  return (
    device !== null &&
    !device.revoked &&
    device.scopes.includes('git:read') &&
    device.scopes.includes('git:commit') &&
    device.scopes.includes('approvals:v2')
  )
}
