import type { MobileWorkspaceFileSaveCommit } from '../../src/lib/mobile/v2'
import { hasMobileClientFeature, type MobileClientFeature } from './clientFeatures'
import { readWorkspaceTextForSave } from './localWorkspaceSave'
import type { MobileDevice } from './store'
import { prepareWorkspaceSaveRecovery } from './workspaceAccess'
import { projectWorkspaceSaveReceipt } from './workspaceSaveResponse'
import type { MobileWorkspaceWritesDeps } from './workspaceWrites'

export type WorkspaceSaveRecovery =
  | { kind: 'none' }
  | { kind: 'response'; payload: unknown }
  | { kind: 'error'; code: 'invalid_request' | 'resource_unavailable'; message: string }
  | { kind: 'unknown' }

/** Replays a receipt only after a process-loss path can prove the final target bytes. */
export async function recoverWorkspaceSaveCommit(
  deps: MobileWorkspaceWritesDeps,
  device: MobileDevice,
  payload: MobileWorkspaceFileSaveCommit,
  requestId: string,
  clientFeatures: readonly MobileClientFeature[],
  isActive: (receiptId: string) => boolean
): Promise<WorkspaceSaveRecovery> {
  if (!hasMobileClientFeature(clientFeatures, 'workspace_save_v1')) return { kind: 'none' }
  const receipt = deps.saves.getCommit(device.deviceId, requestId)
  if (!receipt || isActive(receipt.receiptId)) return { kind: 'none' }
  if (receipt.uploadId !== payload.uploadId)
    return {
      kind: 'error',
      code: 'invalid_request',
      message: 'The save request is invalid. Refresh and try again.',
    }
  if (receipt.state === 'committed' && receipt.response)
    return { kind: 'response', payload: receipt.response }
  if (receipt.state !== 'committing' && receipt.state !== 'uncertain') return { kind: 'none' }
  try {
    const access = await prepareWorkspaceSaveRecovery(device, receipt, deps)
    const current = await readWorkspaceTextForSave(access.root, access.resource.targetPath)
    if (current.hash !== receipt.finalHash || current.bytes.byteLength !== receipt.byteCount) {
      deps.saves.markUncertain(receipt.receiptId)
      return { kind: 'unknown' }
    }
    const response = projectWorkspaceSaveReceipt(receipt, current.hash, current.bytes.byteLength)
    deps.resources.remember({
      projectId: access.project.projectId,
      origin: 'local',
      targetPath: current.resource.targetPath,
      displayPath: current.resource.displayPath,
      kind: 'file',
      size: current.bytes.byteLength,
      revision: current.hash,
    })
    deps.saves.markCommitted(receipt.receiptId, response)
    return { kind: 'response', payload: response }
  } catch {
    deps.saves.markUncertain(receipt.receiptId)
    return { kind: 'unknown' }
  }
}
