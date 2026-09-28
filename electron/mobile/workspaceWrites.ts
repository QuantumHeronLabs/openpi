import type {
  MobileV2RequestPayload,
  MobileWorkspaceCapability,
  MobileWorkspaceFileSaveCancel,
  MobileWorkspaceFileSaveChunk,
  MobileWorkspaceFileSaveChunkResponse,
  MobileWorkspaceFileSaveCommit,
  MobileWorkspaceFileSaveCommitResponse,
} from '../../src/lib/mobile/v2'
import {
  mobileWorkspaceFileSaveCancelResponseSchema,
  mobileWorkspaceFileSaveChunkResponseSchema,
} from '../../src/lib/mobile/v2'
import type { MobileClientFeature } from './clientFeatures'
import type { MobileWorkspaceSaveRegistry } from './saveTypes'
import type { MobileDevice, MobileProjectRef } from './store'
import { canProjectWorkspaceSave, type WorkspaceWriteAccessDeps } from './workspaceAccess'
import { MobileWorkspaceWriteLocks } from './workspaceLocks'
import { beginWorkspaceSave } from './workspaceSaveBegin'
import { commitWorkspaceSave, replayWorkspaceSaveCommit } from './workspaceSaveCommit'
import { recoverPendingWorkspaceSave } from './workspaceSaveLedger'
import type { WorkspaceSaveRecovery } from './workspaceSaveRecovery'
import type { MobileWorkspaceUploads } from './workspaceUploads'
import { WorkspaceWriteError } from './workspaceWriteError'
import {
  assertWorkspaceSaveConnection,
  prepareAuthorizedWorkspaceSave,
} from './workspaceWriteGuard'
import { MobileWorkspaceWriteLifecycle } from './workspaceWriteLifecycle'

type WorkspaceSavePayload = Extract<MobileV2RequestPayload, { op: `workspace.file.save.${string}` }>
export interface MobileWorkspaceWritesDeps extends WorkspaceWriteAccessDeps {
  saves: MobileWorkspaceSaveRegistry
  uploads: MobileWorkspaceUploads
}
/** Main-owned explicit file saves. It never reads or mutates foreground Desktop selection. */
export class MobileWorkspaceWrites {
  private readonly locks = new MobileWorkspaceWriteLocks()
  private readonly lifecycle = new MobileWorkspaceWriteLifecycle()
  private readonly activeCommits = new Set<string>()
  private readonly deviceGenerations = new Map<string, number>()
  constructor(private readonly deps: MobileWorkspaceWritesDeps) {}
  capabilities(
    device: MobileDevice,
    project: MobileProjectRef,
    clientFeatures: readonly MobileClientFeature[]
  ): MobileWorkspaceCapability[] {
    return canProjectWorkspaceSave(
      device,
      project,
      this.deps.isWorkspaceTrusted,
      clientFeatures.includes('workspace_save_v1')
    )
      ? ['file.save']
      : []
  }
  async dispatch(
    device: MobileDevice,
    payload: WorkspaceSavePayload,
    requestId: string,
    clientFeatures: readonly MobileClientFeature[]
  ): Promise<unknown> {
    return this.whileOpen(async () => {
      const generation = this.generation(device.deviceId)
      assertWorkspaceSaveConnection(device, clientFeatures, generation, generation, this.deps)
      switch (payload.op) {
        case 'workspace.file.save.begin':
          return beginWorkspaceSave(
            { uploads: this.deps.uploads, authorizeTarget: this.authorizeTarget.bind(this) },
            device,
            payload,
            requestId,
            clientFeatures,
            generation
          )
        case 'workspace.file.save.chunk':
          return this.chunk(device, payload, clientFeatures, generation)
        case 'workspace.file.save.commit':
          return this.commit(device, payload, requestId, clientFeatures, generation)
        case 'workspace.file.save.cancel':
          return this.cancel(device, payload)
        default: {
          const _exhaustive: never = payload
          return _exhaustive
        }
      }
    })
  }

  async clearDevice(deviceId: string): Promise<void> {
    this.deviceGenerations.set(deviceId, this.generation(deviceId) + 1)
    const release = this.lifecycle.acquire()
    if (!release) return
    try {
      await this.deps.uploads.clearDevice(deviceId)
    } finally {
      release()
    }
  }

  async close(): Promise<void> {
    await this.lifecycle.close()
  }
  async recoverRequest(
    device: MobileDevice,
    payload: WorkspaceSavePayload,
    requestId: string,
    clientFeatures: readonly MobileClientFeature[]
  ): Promise<WorkspaceSaveRecovery> {
    return this.whileOpen(async () => {
      const generation = this.generation(device.deviceId)
      return recoverPendingWorkspaceSave(
        this.deps,
        device,
        payload,
        requestId,
        clientFeatures,
        (receiptId) => this.activeCommits.has(receiptId),
        async (pendingDevice, pendingFeatures, begin) => {
          await this.authorizeTarget(
            pendingDevice,
            pendingFeatures,
            generation,
            begin.projectId,
            begin.resourceId,
            begin.baseHash
          )
        }
      )
    })
  }
  private async chunk(
    device: MobileDevice,
    payload: MobileWorkspaceFileSaveChunk,
    clientFeatures: readonly MobileClientFeature[],
    generation: number
  ): Promise<MobileWorkspaceFileSaveChunkResponse> {
    const receipt = this.deps.saves.getUpload(device.deviceId, payload.uploadId)
    if (!receipt) throw new WorkspaceWriteError('resource_unavailable')
    return mobileWorkspaceFileSaveChunkResponseSchema.parse(
      await this.deps.uploads.chunk(
        device.deviceId,
        payload.uploadId,
        payload.sequence,
        payload.data,
        async () => {
          await this.authorizeTarget(
            device,
            clientFeatures,
            generation,
            receipt.projectId,
            receipt.resourceId,
            receipt.baseHash
          )
        }
      )
    )
  }

  private async commit(
    device: MobileDevice,
    payload: MobileWorkspaceFileSaveCommit,
    requestId: string,
    clientFeatures: readonly MobileClientFeature[],
    generation: number
  ): Promise<MobileWorkspaceFileSaveCommitResponse> {
    const replay = this.deps.saves.getCommit(device.deviceId, requestId)
    if (replay) return replayWorkspaceSaveCommit(replay, payload.uploadId)
    const pending = this.deps.saves.getUpload(device.deviceId, payload.uploadId)
    if (!pending) throw new WorkspaceWriteError('resource_unavailable')
    const uploaded = await this.deps.uploads.bytes(device.deviceId, payload.uploadId)
    this.lifecycle.assertOpen()
    await this.authorizeTarget(
      device,
      clientFeatures,
      generation,
      pending.projectId,
      pending.resourceId,
      pending.baseHash
    )
    const receipt = this.deps.saves.bindCommit(device.deviceId, payload.uploadId, requestId)
    if (receipt.state !== 'committing') return replayWorkspaceSaveCommit(receipt, payload.uploadId)
    if (this.activeCommits.has(receipt.receiptId))
      return replayWorkspaceSaveCommit(receipt, payload.uploadId)
    // Mark before any await so a duplicate pending request cannot misclassify a live save as crashed.
    this.activeCommits.add(receipt.receiptId)
    try {
      await this.deps.uploads.detachForCommit(device.deviceId, receipt.uploadId)
      return await this.locks.exclusive(`${receipt.projectId}:${receipt.resourceId}`, async () =>
        commitWorkspaceSave(
          {
            ...this.deps,
            authorizeTarget: this.authorizeTarget.bind(this),
            assertConnection: (currentDevice, currentFeatures, currentGeneration) => {
              this.lifecycle.assertOpen()
              assertWorkspaceSaveConnection(
                currentDevice,
                currentFeatures,
                currentGeneration,
                this.generation(currentDevice.deviceId),
                this.deps
              )
            },
          },
          device,
          receipt,
          uploaded.bytes,
          clientFeatures,
          generation
        )
      )
    } finally {
      this.activeCommits.delete(receipt.receiptId)
    }
  }

  private async cancel(
    device: MobileDevice,
    payload: MobileWorkspaceFileSaveCancel
  ): Promise<unknown> {
    await this.deps.uploads.cancel(device.deviceId, payload.uploadId)
    return mobileWorkspaceFileSaveCancelResponseSchema.parse({
      uploadId: payload.uploadId,
      cancelled: true,
    })
  }

  private async authorizeTarget(
    device: MobileDevice,
    clientFeatures: readonly MobileClientFeature[],
    generation: number,
    projectId: string,
    resourceId: string,
    baseHash: string
  ) {
    this.lifecycle.assertOpen()
    const access = await prepareAuthorizedWorkspaceSave(
      device,
      clientFeatures,
      generation,
      this.generation(device.deviceId),
      projectId,
      resourceId,
      baseHash,
      this.deps
    )
    this.lifecycle.assertOpen()
    return access
  }

  private generation(deviceId: string): number {
    return this.deviceGenerations.get(deviceId) ?? 0
  }

  private async whileOpen<T>(action: () => Promise<T>): Promise<T> {
    const release = this.lifecycle.acquire()
    if (!release) throw new WorkspaceWriteError('internal_unavailable')
    try {
      this.lifecycle.assertOpen()
      return await action()
    } finally {
      release()
    }
  }
}
