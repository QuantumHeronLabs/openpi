import { randomUUID } from 'node:crypto'
import type { MobileGitCommitPreview, MobileGitCommitReceipt } from '../../src/lib/mobile/v2'
import { mobileGitCommitPreviewSchema } from '../../src/lib/mobile/v2'
import { withGitLock } from '../git/gitLock'
import { MOBILE_APPROVAL_V2_TTL_MS } from './approvalBroker'
import { hasMobileClientFeature, type MobileClientFeature } from './clientFeatures'
import { readMobileGitCommitReview, requireMobileGitCommitBindings } from './gitCommitReview'
import { MobileGitCommitRunner } from './gitCommitRun'
import {
  MobileGitCommitFence,
  markMobileGitCommitUnknown,
  mobileGitCommitBinding,
  mobileGitCommitOperationHash,
  projectCurrentMobileGitCommitReceipt,
  projectMobileGitCommitReceipt,
} from './gitCommitState'
import {
  canonicalGitCommitBindingHash,
  MobileGitCommitBindingCollisionError,
  type MobileGitCommitReceipt as StoredCommitReceipt,
} from './gitCommitStore'
import type {
  CommitPayload,
  CommitRequest,
  MobileGitCommitAuthority,
  MobileGitCommitRecovery,
} from './gitCommitTypes'
import { GitMutationError, GitReadError } from './gitErrors'
import { LocalGit } from './localGit'
import type { MobileDevice } from './store'

export type { MobileGitCommitRecovery } from './gitCommitTypes'

interface ActiveCommit {
  deviceId: string
  approvalId: string
}

/**
 * Main-owned exact reviewed-set commit flow. The Android client sees only an
 * opaque receipt and the safe review manifest; fixed Git execution stays here.
 */
export class MobileGitCommits {
  private readonly local = new LocalGit()
  private readonly active = new Map<string, ActiveCommit>()
  private readonly fence: MobileGitCommitFence
  private readonly runner: MobileGitCommitRunner

  constructor(private readonly authority: MobileGitCommitAuthority) {
    this.fence = new MobileGitCommitFence(authority.getDevice)
    this.runner = new MobileGitCommitRunner(authority)
  }

  async dispatch(
    device: MobileDevice,
    payload: CommitPayload,
    requestId: string | undefined,
    clientFeatures: readonly MobileClientFeature[]
  ): Promise<MobileGitCommitPreview | MobileGitCommitReceipt> {
    this.assertClientFeature(clientFeatures)
    this.assertCurrentCommitScope(device)
    switch (payload.op) {
      case 'git.commit.preview':
        return this.preview(device, payload)
      case 'git.commit':
        if (!requestId) throw new GitMutationError('invalid_request')
        return this.begin(device, payload, requestId)
      case 'git.commit.receipt':
        return this.receipt(device, payload.projectId, payload.receiptId)
      default: {
        const _exhaustive: never = payload
        return _exhaustive
      }
    }
  }

  async recover(
    device: MobileDevice,
    payload: CommitRequest,
    requestId: string,
    clientFeatures: readonly MobileClientFeature[]
  ): Promise<MobileGitCommitRecovery> {
    this.assertClientFeature(clientFeatures)
    this.assertCurrentCommitScope(device)
    await this.authority.prepare(device, payload.projectId, 'git:commit')
    const receipt = this.authority.receipts.get(device.deviceId, requestId)
    if (!receipt) return { kind: 'none' }
    if (
      receipt.bindingHash !==
      canonicalGitCommitBindingHash(mobileGitCommitBinding(device, payload, requestId))
    )
      throw new GitMutationError('invalid_request')
    if (receipt.state === 'awaiting_approval' && this.active.has(receipt.commitId))
      return { kind: 'in_progress' }
    if (receipt.state === 'completed' || receipt.state === 'denied')
      return {
        kind: 'response',
        payload: projectCurrentMobileGitCommitReceipt(
          this.authority.receipts,
          receipt,
          this.active.has(receipt.commitId)
        ),
      }
    if (receipt.state === 'awaiting_approval' || receipt.state === 'executing')
      markMobileGitCommitUnknown(this.authority.receipts, receipt.commitId)
    return { kind: 'unknown' }
  }

  clearDevice(deviceId: string): void {
    this.fence.clear(deviceId)
    const broker = this.authority.getApprovalBroker()
    for (const [commitId, active] of this.active) {
      if (active.deviceId !== deviceId) continue
      broker?.cancel(active.approvalId)
      this.active.delete(commitId)
    }
    this.authority.receipts.clearDevice(deviceId)
  }

  private async preview(
    device: MobileDevice,
    payload: Extract<CommitPayload, { op: 'git.commit.preview' }>
  ): Promise<MobileGitCommitPreview> {
    const initial = await this.authority.prepare(device, payload.projectId, 'git:commit')
    return withGitLock(initial.root.canonicalPath, async () => {
      const prepared = await this.authority.prepareForLock(
        device,
        payload.projectId,
        initial,
        'git:commit'
      )
      const review = await readMobileGitCommitReview(this.authority.snapshots, this.local, prepared)
      if (
        payload.expectedStatusRevision &&
        payload.expectedStatusRevision !== review.snapshot.statusRevision
      )
        throw new GitReadError('stale_git')
      await this.authority.prepareForLock(device, payload.projectId, prepared, 'git:commit')
      return mobileGitCommitPreviewSchema.parse({
        projectId: payload.projectId,
        branch: review.snapshot.branch,
        isDetached: review.snapshot.isDetached,
        statusRevision: review.snapshot.statusRevision,
        stagedSetDigest: review.stagedSetDigest,
        items: review.entries.map((entry) => {
          const binding = this.authority.store.remember({
            deviceId: device.deviceId,
            projectId: prepared.project.projectId,
            rootKey: prepared.rootKey,
            statusRevision: review.snapshot.statusRevision,
            targetPath: entry.displayPath,
            sourceHash: entry.sourceHash,
            displayPath: entry.displayPath,
            status: entry.status,
            area: entry.area,
            addedLines: 0,
            removedLines: 0,
            diffAvailable: true,
          })
          return { changeId: binding.changeId, displayPath: binding.displayPath }
        }),
      })
    })
  }

  private async begin(
    device: MobileDevice,
    payload: CommitRequest,
    requestId: string
  ): Promise<MobileGitCommitReceipt> {
    const permit = this.fence.capture(device)
    if (!permit) throw new GitReadError('scope_denied')
    const binding = mobileGitCommitBinding(device, payload, requestId)
    const known = this.authority.receipts.get(device.deviceId, requestId)
    if (known) {
      if (known.bindingHash !== canonicalGitCommitBindingHash(binding))
        throw new GitMutationError('invalid_request')
      return this.currentReceipt(known)
    }
    const initial = await this.authority.prepare(device, payload.projectId, 'git:commit')
    const review = await withGitLock(initial.root.canonicalPath, async () => {
      const prepared = await this.authority.prepareForLock(
        device,
        payload.projectId,
        initial,
        'git:commit'
      )
      const current = await readMobileGitCommitReview(
        this.authority.snapshots,
        this.local,
        prepared
      )
      requireMobileGitCommitBindings(this.authority.store, device, prepared, payload, current)
      await this.authority.prepareForLock(device, payload.projectId, prepared, 'git:commit')
      return current
    })
    const broker = this.authority.getApprovalBroker()
    if (!broker) throw new GitMutationError('request_outcome_unknown')
    const now = Date.now()
    const approvalDeadline = now + MOBILE_APPROVAL_V2_TTL_MS
    const approvalId = randomUUID()
    const expiresAt = new Date(approvalDeadline).toISOString()
    let receipt: StoredCommitReceipt
    try {
      receipt = this.authority.receipts.begin(binding, { approvalId, expiresAt })
    } catch (error) {
      if (error instanceof MobileGitCommitBindingCollisionError)
        throw new GitMutationError('invalid_request')
      throw error
    }
    if (!receipt.isNew) return this.currentReceipt(receipt)
    this.active.set(receipt.commitId, { deviceId: device.deviceId, approvalId })
    const decision = broker.start(
      {
        projectId: payload.projectId,
        threadId: null,
        origin: 'mobile',
        epoch: 0,
        revision: 0,
        operationKind: 'git.commit',
        operationHash: mobileGitCommitOperationHash(receipt.commitId, binding, review),
        isCurrent: () => this.fence.allows(permit) && this.active.has(receipt.commitId),
      },
      now,
      approvalId
    )
    if (decision.approvalId !== approvalId) {
      this.active.delete(receipt.commitId)
      try {
        this.authority.receipts.deny(receipt.commitId)
      } catch {
        markMobileGitCommitUnknown(this.authority.receipts, receipt.commitId)
      }
      return this.currentReceipt(
        this.authority.receipts.get(device.deviceId, requestId) ?? {
          ...receipt,
          state: 'unknown',
        }
      )
    }
    void this.runner
      .run({
        commitId: receipt.commitId,
        device,
        payload,
        permit,
        initial,
        decision: decision.decision,
        finalPermit: () => this.fence.allows(permit) && Date.now() < approvalDeadline,
      })
      .finally(() => this.active.delete(receipt.commitId))
    return projectMobileGitCommitReceipt(receipt)
  }

  private async receipt(
    device: MobileDevice,
    projectId: string,
    receiptId: string
  ): Promise<MobileGitCommitReceipt> {
    await this.authority.prepare(device, projectId, 'git:commit')
    const receipt = this.authority.receipts.getById(device.deviceId, receiptId)
    if (!receipt || receipt.projectId !== projectId) throw new GitReadError('resource_unavailable')
    return this.currentReceipt(receipt)
  }

  private currentReceipt(receipt: StoredCommitReceipt): MobileGitCommitReceipt {
    return projectCurrentMobileGitCommitReceipt(
      this.authority.receipts,
      receipt,
      this.active.has(receipt.commitId)
    )
  }

  private assertClientFeature(clientFeatures: readonly MobileClientFeature[]): void {
    if (!hasMobileClientFeature(clientFeatures, 'git_commit_v1'))
      throw new GitReadError('scope_denied')
  }

  private assertCurrentCommitScope(device: MobileDevice): void {
    if (!this.fence.capture(device)) throw new GitReadError('scope_denied')
  }
}
