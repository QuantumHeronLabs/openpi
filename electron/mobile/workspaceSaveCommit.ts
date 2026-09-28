import type { MobileWorkspaceFileSaveCommitResponse } from '../../src/lib/mobile/v2'
import type { MobileClientFeature } from './clientFeatures'
import { readWorkspaceTextForSave, replaceWorkspaceText } from './localWorkspaceSave'
import type { MobileWorkspaceResourceRegistry } from './resourceStore'
import type { MobileWorkspaceSaveReceipt, MobileWorkspaceSaveRegistry } from './saveTypes'
import type { MobileDevice } from './store'
import type { WorkspaceWriteAccess } from './workspaceAccess'
import { projectWorkspaceSaveReceipt } from './workspaceSaveResponse'
import type { MobileWorkspaceUploads } from './workspaceUploads'
import { WorkspaceWriteError } from './workspaceWriteError'

export interface WorkspaceSaveCommitDeps {
  resources: MobileWorkspaceResourceRegistry
  saves: MobileWorkspaceSaveRegistry
  uploads: MobileWorkspaceUploads
  authorizeTarget: (
    device: MobileDevice,
    clientFeatures: readonly MobileClientFeature[],
    generation: number,
    projectId: string,
    resourceId: string,
    baseHash: string
  ) => Promise<WorkspaceWriteAccess>
  assertConnection: (
    device: MobileDevice,
    clientFeatures: readonly MobileClientFeature[],
    generation: number
  ) => void
}

export function replayWorkspaceSaveCommit(
  receipt: MobileWorkspaceSaveReceipt,
  uploadId: string
): MobileWorkspaceFileSaveCommitResponse {
  if (receipt.uploadId !== uploadId) throw new WorkspaceWriteError('invalid_request')
  if (receipt.state === 'committed' && receipt.response) return receipt.response
  if (receipt.state === 'uncertain') throw new WorkspaceWriteError('request_outcome_unknown', true)
  throw new WorkspaceWriteError('request_in_progress')
}

/** Executes the one irreversible save step under the caller's resource lock. */
export async function commitWorkspaceSave(
  deps: WorkspaceSaveCommitDeps,
  device: MobileDevice,
  receipt: MobileWorkspaceSaveReceipt,
  bytes: Buffer,
  clientFeatures: readonly MobileClientFeature[],
  generation: number
): Promise<MobileWorkspaceFileSaveCommitResponse> {
  let replacementCompleted = false
  try {
    const access = await deps.authorizeTarget(
      device,
      clientFeatures,
      generation,
      receipt.projectId,
      receipt.resourceId,
      receipt.baseHash
    )
    const current = await readWorkspaceTextForSave(access.root, access.resource.targetPath)
    if (current.hash !== receipt.baseHash) throw new WorkspaceWriteError('stale_file')
    const written = await replaceWorkspaceText(
      access.root,
      access.resource.targetPath,
      receipt.baseHash,
      receipt.finalHash,
      bytes,
      async () => {
        const finalAccess = await deps.authorizeTarget(
          device,
          clientFeatures,
          generation,
          receipt.projectId,
          receipt.resourceId,
          receipt.baseHash
        )
        if (finalAccess.verifiedResource.targetPath !== access.verifiedResource.targetPath)
          throw new WorkspaceWriteError('stale_file')
      },
      () => deps.assertConnection(device, clientFeatures, generation)
    )
    replacementCompleted = true
    const response = projectWorkspaceSaveReceipt(receipt, written.hash, written.bytes.byteLength)
    deps.resources.remember({
      projectId: access.project.projectId,
      origin: 'local',
      targetPath: written.resource.targetPath,
      displayPath: written.resource.displayPath,
      kind: 'file',
      size: written.bytes.byteLength,
      revision: written.hash,
    })
    deps.saves.markCommitted(receipt.receiptId, response)
    await deps.uploads.complete(device.deviceId, receipt.uploadId)
    return response
  } catch (error) {
    const typed =
      error instanceof WorkspaceWriteError ? error : new WorkspaceWriteError('internal_unavailable')
    if (replacementCompleted || typed.uncertain) {
      deps.saves.markUncertain(receipt.receiptId)
      await deps.uploads.complete(device.deviceId, receipt.uploadId).catch(() => undefined)
      throw new WorkspaceWriteError('request_outcome_unknown', true)
    }
    await deps.uploads.abort(device.deviceId, receipt.uploadId).catch(() => undefined)
    throw typed
  }
}
