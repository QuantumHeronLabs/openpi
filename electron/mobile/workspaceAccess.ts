import type {
  MobileWorkspaceResourceRecord,
  MobileWorkspaceResourceRegistry,
} from './resourceStore'
import type { MobileWorkspaceSaveReceipt } from './saveTypes'
import type { MobileDevice, MobileProjectRef } from './store'
import { WorkspaceReadError } from './workspaceErrors'
import {
  resolveWorkspaceResource,
  resolveWorkspaceRoot,
  type VerifiedWorkspaceResource,
  type WorkspaceRoot,
} from './workspaceIdentity'
import { WorkspaceWriteError } from './workspaceWriteError'

export interface WorkspaceWriteAccessDeps {
  resources: MobileWorkspaceResourceRegistry
  getProjects: () => MobileProjectRef[]
  getDevice: (deviceId: string) => MobileDevice | null
  isWorkspaceTrusted: (workspacePath: string) => boolean
}

export interface WorkspaceWriteAccess {
  project: MobileProjectRef
  root: WorkspaceRoot
  resource: MobileWorkspaceResourceRecord
  verifiedResource: VerifiedWorkspaceResource
}

function isLocal(project: MobileProjectRef): boolean {
  return (
    (project.executionKind === 'local' || project.executionKind === undefined) &&
    !project.workspacePath.toLowerCase().startsWith('ssh://')
  )
}

function requireCurrentEditorDevice(device: MobileDevice, deps: WorkspaceWriteAccessDeps): void {
  const currentDevice = deps.getDevice(device.deviceId)
  if (
    !currentDevice ||
    currentDevice.revoked ||
    !currentDevice.scopes.includes('workspace:read') ||
    !currentDevice.scopes.includes('workspace:write')
  )
    throw new WorkspaceWriteError('scope_denied')
}

function requireAvailableLocalProject(
  projectId: string,
  deps: WorkspaceWriteAccessDeps
): MobileProjectRef {
  const project = deps.getProjects().find((candidate) => candidate.projectId === projectId)
  if (!project) throw new WorkspaceWriteError('project_unavailable')
  if (project.available === false) {
    if (project.executionKind === 'local' || project.executionKind === 'unavailable')
      throw new WorkspaceWriteError('project_unavailable')
    throw new WorkspaceWriteError('origin_unavailable')
  }
  if (!isLocal(project)) throw new WorkspaceWriteError('origin_unavailable')
  return project
}

async function verifyWriteResource(
  project: MobileProjectRef,
  resource: MobileWorkspaceResourceRecord,
  deps: WorkspaceWriteAccessDeps
): Promise<WorkspaceWriteAccess> {
  if (resource.origin !== 'local' || resource.kind !== 'file' || !resource.revision)
    throw new WorkspaceWriteError('resource_unavailable')
  try {
    const root = await resolveWorkspaceRoot(project.workspacePath)
    if (!deps.isWorkspaceTrusted(root.canonicalPath))
      throw new WorkspaceWriteError('resource_forbidden')
    const verifiedResource = await resolveWorkspaceResource(root, resource.targetPath, 'file')
    if (verifiedResource.displayPath !== resource.displayPath)
      throw new WorkspaceWriteError('resource_unavailable')
    return { project, root, resource, verifiedResource }
  } catch (error) {
    if (error instanceof WorkspaceWriteError) throw error
    if (error instanceof WorkspaceReadError) {
      if (error.code === 'project_unavailable') throw new WorkspaceWriteError('project_unavailable')
      if (error.code === 'origin_unavailable') throw new WorkspaceWriteError('origin_unavailable')
      if (error.code === 'resource_forbidden') throw new WorkspaceWriteError('resource_forbidden')
    }
    throw new WorkspaceWriteError('resource_unavailable')
  }
}

/** Re-resolves every mobile write target under the current canonical trusted root. */
export async function prepareWorkspaceWrite(
  device: MobileDevice,
  projectId: string,
  resourceId: string,
  deps: WorkspaceWriteAccessDeps
): Promise<WorkspaceWriteAccess> {
  requireCurrentEditorDevice(device, deps)
  const project = requireAvailableLocalProject(projectId, deps)
  const resource = deps.resources.getOwned(device.deviceId, projectId, resourceId)
  if (!resource) throw new WorkspaceWriteError('resource_unavailable')
  return verifyWriteResource(project, resource, deps)
}

/**
 * A durable receipt may outlive its safe-read revision after its proven save
 * advances the mapping. It is never a fresh write authority: current scopes,
 * project availability, canonical trust, containment, and identity are all
 * checked again before replaying its sanitized result.
 */
export async function prepareWorkspaceSaveRecovery(
  device: MobileDevice,
  receipt: MobileWorkspaceSaveReceipt,
  deps: WorkspaceWriteAccessDeps
): Promise<WorkspaceWriteAccess> {
  requireCurrentEditorDevice(device, deps)
  const project = requireAvailableLocalProject(receipt.projectId, deps)
  const resource = deps.resources.get(receipt.projectId, receipt.resourceId)
  if (
    !resource ||
    resource.displayPath !== receipt.displayPath ||
    (resource.revision !== receipt.baseHash && resource.revision !== receipt.finalHash)
  )
    throw new WorkspaceWriteError('resource_unavailable')
  return verifyWriteResource(project, resource, deps)
}

export function canProjectWorkspaceSave(
  device: MobileDevice,
  project: MobileProjectRef,
  isWorkspaceTrusted: (workspacePath: string) => boolean,
  negotiated: boolean
): boolean {
  return (
    negotiated &&
    isLocal(project) &&
    project.available !== false &&
    device.scopes.includes('workspace:read') &&
    device.scopes.includes('workspace:write') &&
    isWorkspaceTrusted(project.workspacePath)
  )
}
