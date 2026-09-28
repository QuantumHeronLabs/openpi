import { type BigIntStats, constants } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import fs from 'node:fs/promises'
import path from 'node:path'
import { WorkspaceReadError } from './workspaceErrors'
import {
  isMobileWorkspacePathForbidden,
  isWithinWorkspace,
  mobileDisplayPath,
} from './workspaceSafety'

export interface WorkspaceIdentity {
  device: bigint
  inode: bigint
}

export interface WorkspaceRoot {
  requestedPath: string
  canonicalPath: string
  identity: WorkspaceIdentity
}

export interface VerifiedWorkspaceResource {
  targetPath: string
  displayPath: string
  kind: 'file' | 'directory'
  size: number
  identity: WorkspaceIdentity
}

function samePath(left: string, right: string): boolean {
  const normalizedLeft = path.resolve(left)
  const normalizedRight = path.resolve(right)
  return process.platform === 'win32'
    ? normalizedLeft.toLowerCase() === normalizedRight.toLowerCase()
    : normalizedLeft === normalizedRight
}

export function workspaceIdentityForStats(stats: BigIntStats): WorkspaceIdentity {
  if (stats.dev < 0n || stats.ino <= 0n) throw new WorkspaceReadError('resource_forbidden')
  return { device: stats.dev, inode: stats.ino }
}

export function sameIdentity(left: WorkspaceIdentity, right: WorkspaceIdentity): boolean {
  return left.device === right.device && left.inode === right.inode
}

function requireSafeRoot(root: string): void {
  if (isMobileWorkspacePathForbidden(root, root)) throw new WorkspaceReadError('resource_forbidden')
}

/** Resolves a local root once and captures a stable identity for this dispatch. */
export async function resolveWorkspaceRoot(requestedPath: string): Promise<WorkspaceRoot> {
  try {
    const requested = await fs.lstat(requestedPath)
    if (requested.isSymbolicLink()) throw new WorkspaceReadError('resource_forbidden')
    if (!requested.isDirectory()) throw new WorkspaceReadError('project_unavailable')
    const canonicalPath = await fs.realpath(requestedPath)
    const canonical = await fs.lstat(canonicalPath)
    if (canonical.isSymbolicLink() || !canonical.isDirectory())
      throw new WorkspaceReadError('resource_forbidden')
    requireSafeRoot(canonicalPath)
    return {
      requestedPath,
      canonicalPath,
      identity: workspaceIdentityForStats(await fs.stat(canonicalPath, { bigint: true })),
    }
  } catch (error) {
    if (error instanceof WorkspaceReadError) throw error
    throw new WorkspaceReadError('project_unavailable')
  }
}

/** Rechecks the configured root so a post-trust symlink, junction, or swap fails closed. */
export async function assertWorkspaceRoot(root: WorkspaceRoot): Promise<void> {
  try {
    const requested = await fs.lstat(root.requestedPath)
    if (requested.isSymbolicLink() || !requested.isDirectory())
      throw new WorkspaceReadError('resource_forbidden')
    const canonicalPath = await fs.realpath(root.requestedPath)
    if (!samePath(canonicalPath, root.canonicalPath))
      throw new WorkspaceReadError('resource_forbidden')
    const canonical = await fs.lstat(root.canonicalPath)
    if (canonical.isSymbolicLink() || !canonical.isDirectory())
      throw new WorkspaceReadError('resource_forbidden')
    requireSafeRoot(root.canonicalPath)
    if (
      !sameIdentity(
        workspaceIdentityForStats(await fs.stat(root.canonicalPath, { bigint: true })),
        root.identity
      )
    )
      throw new WorkspaceReadError('resource_forbidden')
  } catch (error) {
    if (error instanceof WorkspaceReadError) throw error
    throw new WorkspaceReadError('project_unavailable')
  }
}

/** Revalidates containment and captures the exact file/directory identity before use. */
export async function resolveWorkspaceResource(
  root: WorkspaceRoot,
  targetPath: string,
  expectedKind: 'file' | 'directory'
): Promise<VerifiedWorkspaceResource> {
  try {
    await assertWorkspaceRoot(root)
    const link = await fs.lstat(targetPath)
    if (link.isSymbolicLink()) throw new WorkspaceReadError('resource_forbidden')
    const canonicalPath = await fs.realpath(targetPath)
    if (
      !isWithinWorkspace(root.canonicalPath, canonicalPath) ||
      isMobileWorkspacePathForbidden(root.canonicalPath, canonicalPath)
    )
      throw new WorkspaceReadError('resource_forbidden')
    const stats = await fs.stat(canonicalPath, { bigint: true })
    const kind = stats.isDirectory() ? 'directory' : stats.isFile() ? 'file' : null
    if (!kind || kind !== expectedKind) throw new WorkspaceReadError('resource_unavailable')
    const displayPath = mobileDisplayPath(root.canonicalPath, canonicalPath)
    if (!displayPath) throw new WorkspaceReadError('resource_unavailable')
    return {
      targetPath: canonicalPath,
      displayPath,
      kind,
      size: Math.min(Number(stats.size), Number.MAX_SAFE_INTEGER),
      identity: workspaceIdentityForStats(stats),
    }
  } catch (error) {
    if (error instanceof WorkspaceReadError) throw error
    throw new WorkspaceReadError('resource_unavailable')
  }
}

async function verifyOpenFile(
  root: WorkspaceRoot,
  resource: VerifiedWorkspaceResource,
  handle: FileHandle
): Promise<void> {
  await assertWorkspaceRoot(root)
  const link = await fs.lstat(resource.targetPath)
  if (link.isSymbolicLink()) throw new WorkspaceReadError('resource_forbidden')
  const canonicalPath = await fs.realpath(resource.targetPath)
  if (
    !samePath(canonicalPath, resource.targetPath) ||
    !isWithinWorkspace(root.canonicalPath, canonicalPath) ||
    isMobileWorkspacePathForbidden(root.canonicalPath, canonicalPath)
  )
    throw new WorkspaceReadError('resource_forbidden')
  const byPath = await fs.stat(canonicalPath, { bigint: true })
  const byHandle = await handle.stat({ bigint: true })
  if (
    !byPath.isFile() ||
    !byHandle.isFile() ||
    !sameIdentity(workspaceIdentityForStats(byPath), resource.identity) ||
    !sameIdentity(workspaceIdentityForStats(byHandle), resource.identity)
  )
    throw new WorkspaceReadError('resource_forbidden')
}

/** Uses O_NOFOLLOW where Electron's host OS supports it, then verifies identity on every platform. */
export async function openVerifiedWorkspaceFile(
  root: WorkspaceRoot,
  resource: VerifiedWorkspaceResource
): Promise<FileHandle> {
  const noFollow = typeof constants.O_NOFOLLOW === 'number' ? constants.O_NOFOLLOW : 0
  let handle: FileHandle | null = null
  try {
    handle = await fs.open(resource.targetPath, constants.O_RDONLY | noFollow)
    await verifyOpenFile(root, resource, handle)
    return handle
  } catch (error) {
    await handle?.close().catch(() => undefined)
    if (error instanceof WorkspaceReadError) throw error
    throw new WorkspaceReadError('resource_forbidden')
  }
}

export async function reverifyOpenWorkspaceFile(
  root: WorkspaceRoot,
  resource: VerifiedWorkspaceResource,
  handle: FileHandle
): Promise<void> {
  try {
    await verifyOpenFile(root, resource, handle)
  } catch (error) {
    if (error instanceof WorkspaceReadError) throw error
    throw new WorkspaceReadError('resource_forbidden')
  }
}
