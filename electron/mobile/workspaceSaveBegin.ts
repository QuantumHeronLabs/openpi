import { randomUUID } from 'node:crypto'
import {
  type MobileWorkspaceFileSaveBegin,
  type MobileWorkspaceFileSaveBeginResponse,
  mobileWorkspaceFileSaveBeginResponseSchema,
} from '../../src/lib/mobile/v2'
import type { MobileClientFeature } from './clientFeatures'
import { readWorkspaceTextForSave } from './localWorkspaceSave'
import type { MobileDevice } from './store'
import type { WorkspaceWriteAccess } from './workspaceAccess'
import type { MobileWorkspaceUploads } from './workspaceUploads'
import { WorkspaceWriteError } from './workspaceWriteError'

export interface WorkspaceSaveBeginDeps {
  uploads: MobileWorkspaceUploads
  authorizeTarget: (
    device: MobileDevice,
    clientFeatures: readonly MobileClientFeature[],
    generation: number,
    projectId: string,
    resourceId: string,
    baseHash: string
  ) => Promise<WorkspaceWriteAccess>
}

/** Revalidates one explicit read target before reserving private source-byte staging. */
export async function beginWorkspaceSave(
  deps: WorkspaceSaveBeginDeps,
  device: MobileDevice,
  payload: MobileWorkspaceFileSaveBegin,
  requestId: string,
  clientFeatures: readonly MobileClientFeature[],
  generation: number
): Promise<MobileWorkspaceFileSaveBeginResponse> {
  const access = await deps.authorizeTarget(
    device,
    clientFeatures,
    generation,
    payload.projectId,
    payload.resourceId,
    payload.baseHash
  )
  const current = await readWorkspaceTextForSave(access.root, access.resource.targetPath)
  if (current.hash !== payload.baseHash) throw new WorkspaceWriteError('stale_file')
  const progress = await deps.uploads.begin(
    {
      deviceId: device.deviceId,
      projectId: access.project.projectId,
      resourceId: access.resource.resourceId,
      beginRequestId: requestId,
      uploadId: randomUUID(),
      displayPath: access.resource.displayPath,
      baseHash: payload.baseHash,
      finalHash: payload.finalHash,
      byteCount: payload.byteCount,
    },
    async () => {
      await deps.authorizeTarget(
        device,
        clientFeatures,
        generation,
        payload.projectId,
        payload.resourceId,
        payload.baseHash
      )
    }
  )
  return mobileWorkspaceFileSaveBeginResponseSchema.parse({
    uploadId: progress.uploadId,
    resourceId: access.resource.resourceId,
    displayPath: current.resource.displayPath,
    size: payload.byteCount,
    baseHash: payload.baseHash,
    finalHash: payload.finalHash,
    receivedBytes: progress.receivedBytes,
    nextSequence: progress.nextSequence,
  })
}
