import type {
  MobileGitMutationOperation,
  MobileGitMutationResult,
  MobileV2RequestPayload,
} from '../../src/lib/mobile/v2'
import { withGitLock } from '../git/gitLock'
import { hasMobileClientFeature, type MobileClientFeature } from './clientFeatures'
import { GitMutationError, GitReadError } from './gitErrors'
import { LocalGitMutations } from './gitMutate'
import {
  matchesGitMutationResponse,
  requireFinalGitMutationSnapshot,
  sameUnselectedGitState,
} from './gitMutationState'
import { canonicalGitMutationBindingHash, type MobileGitMutationRegistry } from './gitMutationStore'
import type { PreparedGitProject } from './gitReads'
import type { GitSnapshot, MobileGitSnapshots } from './gitSnapshot'
import {
  captureMobileGitStageEntry,
  type MobileGitStageEntry,
  mobileGitSourceHash,
} from './gitSource'
import type { MobileGitChangeBinding, MobileGitStore } from './gitStore'
import type { MobileDevice } from './store'

type GitMutationPayload = Extract<MobileV2RequestPayload, { op: 'git.stage' | 'git.unstage' }>

/** Synchronous authority fence captured before any mutation work begins. */
export interface MobileGitMutationPermit {
  deviceId: string
  generation: number
}

export interface MobileGitMutationAuthority {
  capturePermit(device: MobileDevice): MobileGitMutationPermit
  permitAllows(permit: MobileGitMutationPermit): boolean
  prepare(
    device: MobileDevice,
    projectId: string,
    requiredScope: 'git:read' | 'git:stage'
  ): Promise<PreparedGitProject>
  prepareForLock(
    device: MobileDevice,
    projectId: string,
    expected: PreparedGitProject,
    requiredScope: 'git:read' | 'git:stage'
  ): Promise<PreparedGitProject>
  snapshots: MobileGitSnapshots
  store: MobileGitStore
  registry: MobileGitMutationRegistry
}

export type MobileGitMutationRecovery =
  | { kind: 'none' }
  | { kind: 'response'; payload: MobileGitMutationResult }
  | { kind: 'in_progress' }
  | { kind: 'unknown' }

/** Applies only reviewed, device-bound change handles through fixed local Git index operations. */
export class MobileGitMutations {
  private readonly local = new LocalGitMutations()
  /** Only receipts created by this Desktop process may still be executing. */
  private readonly activeMutationIds = new Set<string>()

  constructor(private readonly authority: MobileGitMutationAuthority) {}

  async dispatch(
    device: MobileDevice,
    payload: GitMutationPayload,
    requestId: string | undefined,
    clientFeatures: readonly MobileClientFeature[]
  ): Promise<MobileGitMutationResult> {
    this.assertClientFeature(clientFeatures)
    if (!requestId) throw new GitMutationError('invalid_request')
    const permit = this.authority.capturePermit(device)
    const operation = operationFor(payload)
    const initial = await this.authority.prepare(device, payload.projectId, 'git:stage')
    const binding = {
      deviceId: device.deviceId,
      requestId,
      operation,
      projectId: payload.projectId,
      expectedStatusRevision: payload.expectedStatusRevision,
      changeIds: payload.changeIds,
    }
    const receipt = this.authority.registry.begin(binding)
    const bindingHash = canonicalGitMutationBindingHash(binding)
    if (receipt.bindingHash !== bindingHash) throw new GitMutationError('invalid_request')
    if (receipt.state === 'completed') {
      if (!receipt.response || !matchesGitMutationResponse(receipt.response, binding))
        throw new GitMutationError('request_outcome_unknown')
      return receipt.response
    }
    if (receipt.state === 'uncertain') throw new GitMutationError('request_outcome_unknown')
    if (!receipt.isNew) {
      if (this.activeMutationIds.has(receipt.mutationId))
        throw new GitMutationError('request_in_progress')
      // A durable pending receipt from an earlier Desktop process cannot prove
      // whether the index update ran. Never resume it or report it as live.
      throw new GitMutationError('request_outcome_unknown')
    }
    this.activeMutationIds.add(receipt.mutationId)
    let indexMayHaveChanged = false
    try {
      return await withGitLock(
        initial.root.canonicalPath,
        async () => {
          const prepared = await this.authority.prepareForLock(
            device,
            payload.projectId,
            initial,
            'git:stage'
          )
          const before = await this.authority.snapshots.read(prepared.root)
          if (before.statusRevision !== payload.expectedStatusRevision)
            throw new GitReadError('stale_git')
          const changes = this.requireChanges(device, prepared, payload, before)
          const stageEntries =
            operation === 'stage' ? await this.captureReviewedEntries(prepared, changes) : []
          await this.authority.prepareForLock(device, payload.projectId, prepared, 'git:stage')
          const mutation =
            operation === 'stage'
              ? await this.local.prepareStage(prepared.root, stageEntries)
              : await this.local.prepareUnstage(prepared.root, changes.map(pathFor), before.head)
          const final = await this.authority.snapshots.read(prepared.root)
          requireFinalGitMutationSnapshot(before, final, changes, stageEntries)
          const finalPermit = () => {
            if (!this.authority.permitAllows(permit)) return false
            indexMayHaveChanged = true
            return true
          }
          await this.local.execute(mutation, finalPermit)
          const after = await this.authority.snapshots.read(prepared.root)
          await this.assertOutcome(before, after, prepared, changes)
          await this.authority.prepareForLock(device, payload.projectId, prepared, 'git:stage')
          const result: MobileGitMutationResult = {
            projectId: payload.projectId,
            operation,
            changeIds: [...payload.changeIds],
            statusRevision: after.statusRevision,
          }
          this.authority.registry.complete(receipt.mutationId, result)
          return result
        },
        { waitForSettlement: true }
      )
    } catch (error) {
      if (indexMayHaveChanged) {
        try {
          this.authority.registry.markUncertain(receipt.mutationId)
        } catch {
          // The index boundary has already been crossed; a failed receipt write
          // must never turn that uncertain result into a replayable error.
        }
        throw new GitMutationError('request_outcome_unknown')
      }
      this.authority.registry.abandonPending(receipt.mutationId)
      throw error
    } finally {
      this.activeMutationIds.delete(receipt.mutationId)
    }
  }

  async recover(
    device: MobileDevice,
    payload: GitMutationPayload,
    requestId: string,
    clientFeatures: readonly MobileClientFeature[]
  ): Promise<MobileGitMutationRecovery> {
    this.assertClientFeature(clientFeatures)
    await this.authority.prepare(device, payload.projectId, 'git:stage')
    const binding = {
      deviceId: device.deviceId,
      requestId,
      operation: operationFor(payload),
      projectId: payload.projectId,
      expectedStatusRevision: payload.expectedStatusRevision,
      changeIds: payload.changeIds,
    }
    const receipt = this.authority.registry.get(device.deviceId, requestId)
    if (!receipt) return { kind: 'none' }
    if (receipt.bindingHash !== canonicalGitMutationBindingHash(binding))
      throw new GitMutationError('invalid_request')
    if (receipt.state === 'completed') {
      if (!receipt.response || !matchesGitMutationResponse(receipt.response, binding))
        return { kind: 'unknown' }
      return { kind: 'response', payload: receipt.response }
    }
    if (receipt.state === 'pending')
      return this.activeMutationIds.has(receipt.mutationId)
        ? { kind: 'in_progress' }
        : { kind: 'unknown' }
    return { kind: 'unknown' }
  }

  private requireChanges(
    device: MobileDevice,
    prepared: PreparedGitProject,
    payload: GitMutationPayload,
    snapshot: GitSnapshot
  ): MobileGitChangeBinding[] {
    const expectedArea = payload.op === 'git.stage' ? 'unstaged' : 'staged'
    const changes = payload.changeIds.map((changeId) =>
      this.authority.store.requireChange(changeId, {
        deviceId: device.deviceId,
        projectId: prepared.project.projectId,
        rootKey: prepared.rootKey,
        statusRevision: snapshot.statusRevision,
      })
    )
    if (changes.some((change) => change.area !== expectedArea))
      throw new GitMutationError('invalid_request')
    if (new Set(changes.map(pathFor)).size !== changes.length)
      throw new GitMutationError('invalid_request')
    return changes
  }

  private async captureReviewedEntries(
    prepared: PreparedGitProject,
    changes: readonly MobileGitChangeBinding[]
  ): Promise<MobileGitStageEntry[]> {
    const entries = await Promise.all(
      changes.map((change) => captureMobileGitStageEntry(prepared.root, change.targetPath))
    )
    for (let index = 0; index < changes.length; index += 1) {
      const change = changes[index]
      const entry = entries[index]
      if (!change || !entry || entry.displayPath !== change.targetPath)
        throw new GitReadError('resource_unavailable')
      if ((entry.source?.sha256 ?? 'missing') !== change.sourceHash)
        throw new GitReadError('stale_git')
    }
    return entries
  }

  private async assertOutcome(
    before: GitSnapshot,
    after: GitSnapshot,
    prepared: PreparedGitProject,
    changes: readonly MobileGitChangeBinding[]
  ): Promise<void> {
    const paths = new Set(changes.map(pathFor))
    if (before.head !== after.head || !sameUnselectedGitState(before, after, paths))
      throw new GitMutationError('request_outcome_unknown')
    for (const change of changes) {
      if ((await mobileGitSourceHash(prepared.root, change.targetPath)) !== change.sourceHash)
        throw new GitMutationError('request_outcome_unknown')
      const stillInOriginalArea = after.entries.some(
        (entry) => entry.displayPath === change.displayPath && entry.area === change.area
      )
      if (stillInOriginalArea) throw new GitMutationError('request_outcome_unknown')
    }
  }

  private assertClientFeature(clientFeatures: readonly MobileClientFeature[]): void {
    if (!hasMobileClientFeature(clientFeatures, 'git_stage_v1'))
      throw new GitReadError('scope_denied')
  }
}

function operationFor(payload: GitMutationPayload): MobileGitMutationOperation {
  return payload.op === 'git.stage' ? 'stage' : 'unstage'
}

function pathFor(change: MobileGitChangeBinding): string {
  return change.targetPath
}
