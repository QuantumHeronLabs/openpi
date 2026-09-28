import { deterministicGatewayError } from './gatewayError'
import type { MobileDevice, MobileProjectRef } from './store'
import { resolveWorkspaceRoot, type WorkspaceRoot } from './workspaceIdentity'

export interface MobileOperationalAccessDeps {
  getProjects: () => MobileProjectRef[]
  getDevice: (deviceId: string) => MobileDevice | null
  isWorkspaceTrusted: (workspacePath: string) => boolean
}

export interface PreparedOperationalProject {
  project: MobileProjectRef
  root: WorkspaceRoot
}

export async function prepareOperationalProject(
  deps: MobileOperationalAccessDeps,
  device: MobileDevice,
  projectId: string
): Promise<PreparedOperationalProject> {
  const current = deps.getDevice(device.deviceId)
  if (!current || current.revoked || !current.scopes.includes('operations:read'))
    throw deterministicGatewayError('scope_denied', 'Operational access is not granted.')
  const project = deps.getProjects().find((candidate) => candidate.projectId === projectId)
  if (!project)
    throw deterministicGatewayError('resource_unavailable', 'This project is no longer available.')
  if (
    project.available === false ||
    project.executionKind !== 'local' ||
    !deps.isWorkspaceTrusted(project.workspacePath)
  )
    throw deterministicGatewayError(
      'resource_unavailable',
      'This project origin is unavailable for operational access.'
    )
  return { project, root: await resolveWorkspaceRoot(project.workspacePath) }
}
