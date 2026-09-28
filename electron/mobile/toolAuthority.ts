import fs from 'node:fs/promises'
import path from 'node:path'
import type { RemotePolicyRequest } from '../pi/sidecarTypes'
import {
  classifySafeCompoundCommand,
  isSafeGitReadCommand,
  isSafeVerificationCommand,
} from './policy'
import type { MobileDevice } from './store'
import { isMobileWorkspacePathForbidden, isWithinWorkspace } from './workspaceSafety'

const PATH_TOOLS = new Set(['read', 'grep', 'find', 'ls', 'edit', 'write'])
const READ_TOOLS = new Set(['read', 'grep', 'find', 'ls'])
const WRITE_TOOLS = new Set(['edit', 'write'])
const RUN_COORDINATION_TOOLS = new Set([
  'openpi_report_run_checkpoint',
  'openpi_report_run_outcome',
  'openpi_request_run_input',
])

interface MobileToolAuthorityContext {
  device: MobileDevice | null
  workspacePath: string
  remoteWorkspace: boolean
  activeGoalRun: boolean
}

interface MobileToolSessionIdentity {
  sessionPath: string | null
  sessionId: string | null
}

export function isCurrentMobileToolBinding(
  runtimeThreadId: string,
  workspacePath: string | null,
  mobileThreadId: string,
  runtimeSession: MobileToolSessionIdentity | null,
  mobileSession: MobileToolSessionIdentity | null
): boolean {
  const sameSession =
    Boolean(runtimeSession && mobileSession) &&
    ((Boolean(runtimeSession?.sessionPath) &&
      runtimeSession?.sessionPath === mobileSession?.sessionPath) ||
      (Boolean(runtimeSession?.sessionId) &&
        runtimeSession?.sessionId === mobileSession?.sessionId))
  return Boolean(workspacePath) && (runtimeThreadId === mobileThreadId || sameSession)
}

/** Revalidates a durable mobile agent grant immediately before each tool call. */
export async function authorizeMobileAgentTool(
  request: RemotePolicyRequest,
  context: MobileToolAuthorityContext
): Promise<boolean> {
  const device = context.device
  if (
    !device ||
    device.revoked ||
    context.remoteWorkspace ||
    !request.context.workspaceTrusted ||
    !device.scopes.includes('agent:tools')
  )
    return false

  if (RUN_COORDINATION_TOOLS.has(request.toolName))
    return request.context.mode === 'goal' || context.activeGoalRun

  if (request.context.mode === 'plan' || request.context.mode === 'side')
    return READ_TOOLS.has(request.toolName) && hasScope(device, 'workspace:read')

  if (PATH_TOOLS.has(request.toolName)) {
    const requiredScope = WRITE_TOOLS.has(request.toolName) ? 'workspace:write' : 'workspace:read'
    if (!hasScope(device, requiredScope)) return false
    return isContainedToolPath(context.workspacePath, request.input)
  }

  if (request.toolName !== 'bash') return false
  if (isSafeGitReadCommand(request.input)) return hasScope(device, 'git:read')
  if (isSafeVerificationCommand(request.input)) return true
  const compoundKind = classifySafeCompoundCommand(request.input, context.workspacePath)
  return compoundKind === 'verification' || (compoundKind !== null && hasScope(device, 'git:read'))
}

function hasScope(device: MobileDevice, scope: string): boolean {
  return device.scopes.includes(scope)
}

async function isContainedToolPath(workspacePath: string, input: unknown): Promise<boolean> {
  if (!isRecord(input)) return false
  const requestedPath = typeof input.path === 'string' && input.path.trim() ? input.path : '.'
  try {
    const root = await fs.realpath(workspacePath)
    const target = path.resolve(root, requestedPath)
    if (!isWithinWorkspace(root, target) || isMobileWorkspacePathForbidden(root, target))
      return false
    const canonicalTarget = await canonicalTargetForTool(target)
    return (
      isWithinWorkspace(root, canonicalTarget) &&
      !isMobileWorkspacePathForbidden(root, canonicalTarget)
    )
  } catch {
    return false
  }
}

async function canonicalTargetForTool(target: string): Promise<string> {
  try {
    return await fs.realpath(target)
  } catch {
    const parent = await fs.realpath(path.dirname(target))
    return path.join(parent, path.basename(target))
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
