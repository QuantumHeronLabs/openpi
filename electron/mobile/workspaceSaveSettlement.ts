import type {
  MobileWorkspaceFileSaveBegin,
  MobileWorkspaceFileSaveCancel,
  MobileWorkspaceFileSaveChunk,
} from '../../src/lib/mobile/v2'
import {
  mobileWorkspaceFileSaveBeginResponseSchema,
  mobileWorkspaceFileSaveCancelResponseSchema,
} from '../../src/lib/mobile/v2'
import type { MobileClientFeature } from './clientFeatures'
import type { MobileWorkspaceSaveReceipt, MobileWorkspaceSaveRegistry } from './saveTypes'
import type { MobileDevice } from './store'
import type { WorkspaceSaveRecovery } from './workspaceSaveRecovery'
import type { MobileWorkspaceUploads } from './workspaceUploads'

type NonCommitSavePayload =
  | MobileWorkspaceFileSaveBegin
  | MobileWorkspaceFileSaveChunk
  | MobileWorkspaceFileSaveCancel

export interface WorkspaceSaveSettlementDeps {
  saves: MobileWorkspaceSaveRegistry
  uploads: MobileWorkspaceUploads
  authorizeBegin: (
    device: MobileDevice,
    clientFeatures: readonly MobileClientFeature[],
    payload: MobileWorkspaceFileSaveBegin
  ) => Promise<void>
}

function matchesBegin(
  receipt: MobileWorkspaceSaveReceipt,
  payload: MobileWorkspaceFileSaveBegin
): boolean {
  return (
    receipt.projectId === payload.projectId &&
    receipt.resourceId === payload.resourceId &&
    receipt.baseHash === payload.baseHash &&
    receipt.finalHash === payload.finalHash &&
    receipt.byteCount === payload.byteCount
  )
}

/**
 * Only the target commit is crash-recovered. These branches merely settle
 * generic pending ledger rows without recreating or continuing source writes.
 */
export async function settlePendingWorkspaceSave(
  deps: WorkspaceSaveSettlementDeps,
  device: MobileDevice,
  payload: NonCommitSavePayload,
  requestId: string,
  clientFeatures: readonly MobileClientFeature[]
): Promise<WorkspaceSaveRecovery> {
  switch (payload.op) {
    case 'workspace.file.save.begin': {
      const receipt = deps.saves.getBegin(device.deviceId, requestId)
      if (!receipt)
        return {
          kind: 'error',
          code: 'resource_unavailable',
          message: 'The staged save is no longer available. Start it again.',
        }
      if (!matchesBegin(receipt, payload))
        return {
          kind: 'error',
          code: 'invalid_request',
          message: 'The save request is invalid. Refresh and try again.',
        }
      if (receipt.state === 'uncertain' || receipt.state === 'committing')
        return { kind: 'unknown' }
      if (receipt.state !== 'uploading' && receipt.state !== 'ready')
        return {
          kind: 'error',
          code: 'resource_unavailable',
          message: 'The staged save is no longer available. Start it again.',
        }
      await deps.authorizeBegin(device, clientFeatures, payload)
      const progress = await deps.uploads.getProgress(device.deviceId, receipt.uploadId)
      if (!progress) {
        await deps.uploads.abort(device.deviceId, receipt.uploadId)
        return {
          kind: 'error',
          code: 'resource_unavailable',
          message: 'The staged save is no longer available. Start it again.',
        }
      }
      return {
        kind: 'response',
        payload: mobileWorkspaceFileSaveBeginResponseSchema.parse({
          uploadId: progress.uploadId,
          resourceId: receipt.resourceId,
          displayPath: receipt.displayPath,
          size: receipt.byteCount,
          baseHash: receipt.baseHash,
          finalHash: receipt.finalHash,
          receivedBytes: progress.receivedBytes,
          nextSequence: progress.nextSequence,
        }),
      }
    }
    case 'workspace.file.save.chunk': {
      const receipt = deps.saves.getUpload(device.deviceId, payload.uploadId)
      if (!receipt)
        return {
          kind: 'error',
          code: 'resource_unavailable',
          message: 'The staged save is no longer available. Start it again.',
        }
      return { kind: 'unknown' }
    }
    case 'workspace.file.save.cancel': {
      const receipt = deps.saves.getUpload(device.deviceId, payload.uploadId)
      if (receipt?.state === 'cancelled')
        return {
          kind: 'response',
          payload: mobileWorkspaceFileSaveCancelResponseSchema.parse({
            uploadId: receipt.uploadId,
            cancelled: true,
          }),
        }
      return receipt
        ? { kind: 'unknown' }
        : {
            kind: 'error',
            code: 'resource_unavailable',
            message: 'The staged save is no longer available. Start it again.',
          }
    }
    default: {
      const _exhaustive: never = payload
      return _exhaustive
    }
  }
}
