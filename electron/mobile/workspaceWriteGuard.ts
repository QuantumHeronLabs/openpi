import type { MobileClientFeature } from './clientFeatures'
import { hasMobileClientFeature } from './clientFeatures'
import type { MobileDevice } from './store'
import {
  prepareWorkspaceWrite,
  type WorkspaceWriteAccess,
  type WorkspaceWriteAccessDeps,
} from './workspaceAccess'
import { WorkspaceWriteError } from './workspaceWriteError'

export function assertWorkspaceSaveConnection(
  device: MobileDevice,
  clientFeatures: readonly MobileClientFeature[],
  generation: number,
  currentGeneration: number,
  deps: WorkspaceWriteAccessDeps
): void {
  if (!hasMobileClientFeature(clientFeatures, 'workspace_save_v1'))
    throw new WorkspaceWriteError('resource_unavailable')
  const current = deps.getDevice(device.deviceId)
  if (
    !current ||
    current.revoked ||
    !current.scopes.includes('workspace:read') ||
    !current.scopes.includes('workspace:write') ||
    currentGeneration !== generation
  )
    throw new WorkspaceWriteError('scope_denied')
}

/** Rechecks connection, current scopes, project availability, canonical trust, and ownership. */
export async function prepareAuthorizedWorkspaceSave(
  device: MobileDevice,
  clientFeatures: readonly MobileClientFeature[],
  generation: number,
  currentGeneration: number,
  projectId: string,
  resourceId: string,
  baseHash: string,
  deps: WorkspaceWriteAccessDeps
): Promise<WorkspaceWriteAccess> {
  assertWorkspaceSaveConnection(device, clientFeatures, generation, currentGeneration, deps)
  const access = await prepareWorkspaceWrite(device, projectId, resourceId, deps)
  if (access.resource.revision !== baseHash) throw new WorkspaceWriteError('stale_file')
  return access
}
