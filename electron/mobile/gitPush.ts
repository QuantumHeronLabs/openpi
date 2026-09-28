import { randomUUID } from 'node:crypto'
import type { MobileGitPushReceipt, MobileV2RequestPayload } from '../../src/lib/mobile/v2'
import { withGitLock } from '../git/gitLock'
import type { MobileApprovalV2Broker } from './approvalBroker'
import { MOBILE_APPROVAL_V2_TTL_MS } from './approvalBroker'
import { hasMobileClientFeature, type MobileClientFeature } from './clientFeatures'
import { GitMutationError, GitReadError } from './gitErrors'
import {
  captureMobileGitPushTarget,
  executeMobileGitPush,
  type MobileGitPushTarget,
} from './gitPushExec'
import {
  type MobileGitPushRequest,
  mobileGitPushOperationHash,
  projectMobileGitPushReceipt,
  pushBinding,
  sameMobileGitPushTarget,
} from './gitPushProjection'
import {
  canonicalGitPushBindingHash,
  MobileGitPushBindingCollisionError,
  type MobileGitPushRegistry,
  type MobileGitPushReceipt as StoredPushReceipt,
} from './gitPushStore'
import type { PreparedGitProject } from './gitReads'
import type { MobileDevice } from './store'

type PushPayload = Extract<MobileV2RequestPayload, { op: `git.push${string}` }>
type PushRequest = MobileGitPushRequest

export type MobileGitPushRecovery =
  | { kind: 'none' }
  | { kind: 'unknown' }
  | { kind: 'in_progress' }
  | { kind: 'response'; payload: MobileGitPushReceipt }

interface PushAuthority {
  getDevice(deviceId: string): MobileDevice | null
  getApprovalBroker(): MobileApprovalV2Broker | null
  prepare(device: MobileDevice, projectId: string, scope: 'git:push'): Promise<PreparedGitProject>
  prepareForLock(
    device: MobileDevice,
    projectId: string,
    expected: PreparedGitProject,
    scope: 'git:push'
  ): Promise<PreparedGitProject>
  snapshotStatusRevision(root: PreparedGitProject['root']): Promise<string>
  receipts: MobileGitPushRegistry
}

interface ActivePush {
  deviceId: string
  approvalId: string
  generation: number
}

/** Fixed-upstream mobile push: no remote or refspec is accepted from Android. */
export class MobileGitPushes {
  private readonly active = new Map<string, ActivePush>()
  private readonly generations = new Map<string, number>()

  constructor(private readonly authority: PushAuthority) {}

  async dispatch(
    device: MobileDevice,
    payload: PushPayload,
    requestId: string | undefined,
    features: readonly MobileClientFeature[]
  ): Promise<MobileGitPushReceipt> {
    this.assertFeature(features)
    this.assertScope(device)
    switch (payload.op) {
      case 'git.push':
        if (!requestId) throw new GitMutationError('invalid_request')
        return this.begin(device, payload, requestId)
      case 'git.push.receipt':
        return this.receipt(device, payload.projectId, payload.receiptId)
      default: {
        const _exhaustive: never = payload
        return _exhaustive
      }
    }
  }

  async recover(
    device: MobileDevice,
    payload: PushRequest,
    requestId: string,
    features: readonly MobileClientFeature[]
  ): Promise<MobileGitPushRecovery> {
    this.assertFeature(features)
    this.assertScope(device)
    await this.authority.prepare(device, payload.projectId, 'git:push')
    const receipt = this.authority.receipts.get(device.deviceId, requestId)
    if (!receipt) return { kind: 'none' }
    if (
      receipt.bindingHash !==
      canonicalGitPushBindingHash({
        deviceId: device.deviceId,
        requestId,
        projectId: payload.projectId,
        expectedStatusRevision: payload.expectedStatusRevision,
        branch: receipt.branch,
        commitId: receipt.commitId,
      })
    )
      throw new GitMutationError('invalid_request')
    if (receipt.state === 'awaiting_approval' && this.active.has(receipt.pushId))
      return { kind: 'in_progress' }
    if (receipt.state === 'awaiting_approval' || receipt.state === 'executing') {
      this.unknown(receipt.pushId)
      return { kind: 'unknown' }
    }
    return { kind: 'response', payload: projectMobileGitPushReceipt(receipt) }
  }

  clearDevice(deviceId: string): void {
    this.generations.set(deviceId, this.generation(deviceId) + 1)
    const broker = this.authority.getApprovalBroker()
    for (const [pushId, active] of this.active) {
      if (active.deviceId !== deviceId) continue
      broker?.cancel(active.approvalId)
      this.active.delete(pushId)
    }
    this.authority.receipts.clearDevice(deviceId)
  }

  private async begin(
    device: MobileDevice,
    payload: PushRequest,
    requestId: string
  ): Promise<MobileGitPushReceipt> {
    const known = this.authority.receipts.get(device.deviceId, requestId)
    if (known) return this.recoverKnown(device, payload, requestId, known)
    const initial = await this.authority.prepare(device, payload.projectId, 'git:push')
    const captured = await withGitLock(initial.root.canonicalPath, async () => {
      const prepared = await this.authority.prepareForLock(
        device,
        payload.projectId,
        initial,
        'git:push'
      )
      const statusRevision = await this.authority.snapshotStatusRevision(prepared.root)
      if (statusRevision !== payload.expectedStatusRevision) throw new GitReadError('stale_git')
      const target = await captureMobileGitPushTarget(prepared.root)
      await this.authority.prepareForLock(device, payload.projectId, prepared, 'git:push')
      return { prepared, target }
    })
    const broker = this.authority.getApprovalBroker()
    if (!broker) throw new GitMutationError('request_outcome_unknown')
    const approvalId = randomUUID()
    const expiresAt = new Date(Date.now() + MOBILE_APPROVAL_V2_TTL_MS).toISOString()
    let receipt: StoredPushReceipt
    try {
      receipt = this.authority.receipts.begin(
        pushBinding(device, requestId, payload, captured.target),
        { approvalId, expiresAt }
      )
    } catch (error) {
      if (error instanceof MobileGitPushBindingCollisionError)
        throw new GitMutationError('invalid_request')
      throw error
    }
    if (!receipt.isNew) return projectMobileGitPushReceipt(receipt)
    const generation = this.generation(device.deviceId)
    this.active.set(receipt.pushId, { deviceId: device.deviceId, approvalId, generation })
    const decision = broker.start(
      {
        projectId: payload.projectId,
        threadId: null,
        origin: 'mobile',
        epoch: 0,
        revision: 0,
        operationKind: 'git.push',
        operationHash: mobileGitPushOperationHash(receipt.pushId, payload, captured.target),
        isCurrent: () =>
          this.permitAllows(device.deviceId, generation) && this.active.has(receipt.pushId),
      },
      Date.now(),
      approvalId
    )
    if (decision.approvalId !== approvalId) {
      this.active.delete(receipt.pushId)
      this.authority.receipts.deny(receipt.pushId)
      return projectMobileGitPushReceipt(
        this.authority.receipts.get(device.deviceId, requestId) ?? { ...receipt, state: 'unknown' }
      )
    }
    void this.run(
      receipt.pushId,
      device,
      payload,
      captured.prepared,
      captured.target,
      decision.decision,
      generation
    ).finally(() => this.active.delete(receipt.pushId))
    return projectMobileGitPushReceipt(receipt)
  }

  private async run(
    pushId: string,
    device: MobileDevice,
    payload: PushRequest,
    initial: PreparedGitProject,
    target: MobileGitPushTarget,
    decision: Promise<'approve' | 'deny'>,
    generation: number
  ): Promise<void> {
    try {
      if ((await decision) !== 'approve') return this.authority.receipts.deny(pushId)
      await withGitLock(initial.root.canonicalPath, async () => {
        const prepared = await this.authority.prepareForLock(
          device,
          payload.projectId,
          initial,
          'git:push'
        )
        const statusRevision = await this.authority.snapshotStatusRevision(prepared.root)
        if (statusRevision !== payload.expectedStatusRevision) throw new GitReadError('stale_git')
        const currentTarget = await captureMobileGitPushTarget(prepared.root)
        if (!sameMobileGitPushTarget(currentTarget, target)) throw new GitReadError('stale_git')
        this.authority.receipts.markExecuting(pushId)
        const outcome = await executeMobileGitPush(prepared.root, target, () =>
          this.permitAllows(device.deviceId, generation)
        )
        if (outcome === 'completed')
          this.authority.receipts.complete(pushId, new Date().toISOString())
        else this.authority.receipts.reject(pushId)
      })
    } catch {
      this.unknown(pushId)
    }
  }

  private async receipt(
    device: MobileDevice,
    projectId: string,
    receiptId: string
  ): Promise<MobileGitPushReceipt> {
    await this.authority.prepare(device, projectId, 'git:push')
    const receipt = this.authority.receipts.getById(device.deviceId, receiptId)
    if (!receipt || receipt.projectId !== projectId) throw new GitReadError('resource_unavailable')
    return projectMobileGitPushReceipt(receipt)
  }

  private recoverKnown(
    device: MobileDevice,
    payload: PushRequest,
    requestId: string,
    known: StoredPushReceipt
  ): MobileGitPushReceipt {
    const hash = canonicalGitPushBindingHash(
      pushBinding(device, requestId, payload, { branch: known.branch, commitId: known.commitId })
    )
    if (hash !== known.bindingHash) throw new GitMutationError('invalid_request')
    return projectMobileGitPushReceipt(known)
  }

  private assertFeature(features: readonly MobileClientFeature[]): void {
    if (!hasMobileClientFeature(features, 'git_push_v1')) throw new GitReadError('scope_denied')
  }
  private assertScope(device: MobileDevice): void {
    if (
      !this.permitAllows(device.deviceId) ||
      !device.scopes.includes('git:read') ||
      !device.scopes.includes('git:push') ||
      !device.scopes.includes('approvals:v2')
    )
      throw new GitReadError('scope_denied')
  }
  private permitAllows(deviceId: string, generation = this.generation(deviceId)): boolean {
    const current = this.authority.getDevice(deviceId)
    return Boolean(
      current &&
        !current.revoked &&
        current.scopes.includes('git:push') &&
        current.scopes.includes('approvals:v2') &&
        generation === this.generation(deviceId)
    )
  }
  private generation(deviceId: string): number {
    return this.generations.get(deviceId) ?? 0
  }
  private unknown(pushId: string): void {
    try {
      this.authority.receipts.markUnknown(pushId)
    } catch {}
  }
}
