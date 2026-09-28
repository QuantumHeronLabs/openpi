import type { MobileV2RequestPayload, MobileWorkspaceFileSaveBegin } from '../../src/lib/mobile/v2'
import type { MobileClientFeature } from './clientFeatures'
import type { MobileWorkspaceSaveRegistry } from './saveTypes'
import type { MobileDevice } from './store'
import type { WorkspaceWriteAccessDeps } from './workspaceAccess'
import { recoverWorkspaceSaveCommit, type WorkspaceSaveRecovery } from './workspaceSaveRecovery'
import { settlePendingWorkspaceSave } from './workspaceSaveSettlement'
import type { MobileWorkspaceUploads } from './workspaceUploads'

type WorkspaceSavePayload = Extract<MobileV2RequestPayload, { op: `workspace.file.save.${string}` }>

export interface WorkspaceSaveLedgerDeps extends WorkspaceWriteAccessDeps {
  saves: MobileWorkspaceSaveRegistry
  uploads: MobileWorkspaceUploads
}

/** Recovers only durable commit outcomes; other pending mutations settle without recreating bytes. */
export async function recoverPendingWorkspaceSave(
  deps: WorkspaceSaveLedgerDeps,
  device: MobileDevice,
  payload: WorkspaceSavePayload,
  requestId: string,
  clientFeatures: readonly MobileClientFeature[],
  isCommitActive: (receiptId: string) => boolean,
  authorizeBegin: (
    device: MobileDevice,
    clientFeatures: readonly MobileClientFeature[],
    payload: MobileWorkspaceFileSaveBegin
  ) => Promise<void>
): Promise<WorkspaceSaveRecovery> {
  if (payload.op === 'workspace.file.save.commit')
    return recoverWorkspaceSaveCommit(
      deps,
      device,
      payload,
      requestId,
      clientFeatures,
      isCommitActive
    )
  return settlePendingWorkspaceSave(
    { ...deps, authorizeBegin },
    device,
    payload,
    requestId,
    clientFeatures
  )
}
