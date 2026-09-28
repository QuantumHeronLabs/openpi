import { isUtf8 } from 'node:buffer'
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import fs from 'node:fs/promises'
import path from 'node:path'
import { MOBILE_WORKSPACE_MAX_FILE_BYTES } from '../../src/lib/mobile/workspace'
import { WorkspaceReadError } from './workspaceErrors'
import {
  assertWorkspaceRoot,
  openVerifiedWorkspaceFile,
  resolveWorkspaceResource,
  reverifyOpenWorkspaceFile,
  sameIdentity,
  type VerifiedWorkspaceResource,
  type WorkspaceRoot,
  workspaceIdentityForStats,
} from './workspaceIdentity'
import { containsMobileSecret } from './workspaceSafety'
import { WorkspaceWriteError } from './workspaceWriteError'

export interface VerifiedWorkspaceText {
  resource: VerifiedWorkspaceResource
  bytes: Buffer
  hash: string
}

function sha256(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function validText(bytes: Buffer): void {
  if (!isUtf8(bytes) || bytes.includes(0)) throw new WorkspaceWriteError('binary_file')
  if (containsMobileSecret(bytes)) throw new WorkspaceWriteError('resource_forbidden')
}

function toWriteError(error: unknown): WorkspaceWriteError {
  if (error instanceof WorkspaceWriteError) return error
  if (error instanceof WorkspaceReadError) {
    if (error.code === 'resource_forbidden') return new WorkspaceWriteError('resource_forbidden')
    if (error.code === 'file_too_large') return new WorkspaceWriteError('file_too_large')
    if (error.code === 'binary_file') return new WorkspaceWriteError('binary_file')
    if (error.code === 'stale_file') return new WorkspaceWriteError('stale_file')
  }
  return new WorkspaceWriteError('resource_unavailable')
}

/** Reads current bytes only after the canonical root, file, and handle agree. */
export async function readWorkspaceTextForSave(
  root: WorkspaceRoot,
  targetPath: string
): Promise<VerifiedWorkspaceText> {
  let handle: FileHandle | null = null
  try {
    const resource = await resolveWorkspaceResource(root, targetPath, 'file')
    if (resource.size > MOBILE_WORKSPACE_MAX_FILE_BYTES)
      throw new WorkspaceWriteError('file_too_large')
    handle = await openVerifiedWorkspaceFile(root, resource)
    const before = await handle.stat()
    if (before.size > MOBILE_WORKSPACE_MAX_FILE_BYTES)
      throw new WorkspaceWriteError('file_too_large')
    const bytes = Buffer.allocUnsafe(before.size)
    let offset = 0
    while (offset < bytes.byteLength) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.byteLength - offset, offset)
      if (bytesRead === 0) break
      offset += bytesRead
    }
    await reverifyOpenWorkspaceFile(root, resource, handle)
    const after = await handle.stat()
    if (offset !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs)
      throw new WorkspaceWriteError('stale_file')
    validText(bytes)
    return { resource, bytes, hash: sha256(bytes) }
  } catch (error) {
    throw toWriteError(error)
  } finally {
    await handle?.close().catch(() => undefined)
  }
}

async function verifiedParent(
  root: WorkspaceRoot,
  resource: VerifiedWorkspaceResource
): Promise<VerifiedWorkspaceResource> {
  const parentPath = path.dirname(resource.targetPath)
  if (path.resolve(parentPath) === path.resolve(root.canonicalPath)) {
    await assertWorkspaceRoot(root)
    return {
      targetPath: root.canonicalPath,
      displayPath: '',
      kind: 'directory',
      size: 0,
      identity: root.identity,
    }
  }
  return resolveWorkspaceResource(root, parentPath, 'directory')
}

async function verifyTemporaryFile(temporaryPath: string, handle: FileHandle): Promise<void> {
  const link = await fs.lstat(temporaryPath)
  if (link.isSymbolicLink() || !link.isFile()) throw new WorkspaceWriteError('resource_forbidden')
  const byPath = await fs.stat(temporaryPath, { bigint: true })
  const byHandle = await handle.stat({ bigint: true })
  if (!sameIdentity(workspaceIdentityForStats(byPath), workspaceIdentityForStats(byHandle)))
    throw new WorkspaceWriteError('resource_forbidden')
}

/**
 * Replaces one verified local text file. Node has no expected-inode rename, so
 * a per-resource caller lock plus final root/file/hash revalidation detects
 * observable swaps. Node exposes no portable expected-inode rename: an
 * unrelated process can still replace the target after that check and before
 * our rename syscall. That narrow cross-process CAS gap is intentionally not
 * claimed as stale protection; a rejected/ambiguous rename is outcome-unknown.
 */
export async function replaceWorkspaceText(
  root: WorkspaceRoot,
  targetPath: string,
  baseHash: string,
  finalHash: string,
  bytes: Buffer,
  beforeRename?: () => void | Promise<void>,
  beforeCommit?: () => void
): Promise<VerifiedWorkspaceText> {
  if (bytes.byteLength > MOBILE_WORKSPACE_MAX_FILE_BYTES)
    throw new WorkspaceWriteError('file_too_large')
  validText(bytes)
  if (sha256(bytes) !== finalHash) throw new WorkspaceWriteError('invalid_request')
  let temporaryPath: string | null = null
  let temporary: FileHandle | null = null
  let renameAttempted = false
  try {
    const initial = await readWorkspaceTextForSave(root, targetPath)
    if (initial.hash !== baseHash) throw new WorkspaceWriteError('stale_file')
    const parent = await verifiedParent(root, initial.resource)
    temporaryPath = path.join(parent.targetPath, `.openpi-mobile-${randomUUID()}.tmp`)
    const noFollow = typeof constants.O_NOFOLLOW === 'number' ? constants.O_NOFOLLOW : 0
    temporary = await fs.open(
      temporaryPath,
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollow,
      0o600
    )
    await verifyTemporaryFile(temporaryPath, temporary)
    let offset = 0
    while (offset < bytes.byteLength) {
      const { bytesWritten } = await temporary.write(
        bytes,
        offset,
        bytes.byteLength - offset,
        offset
      )
      if (bytesWritten === 0) throw new WorkspaceWriteError('internal_unavailable')
      offset += bytesWritten
    }
    await temporary.sync()
    await verifyTemporaryFile(temporaryPath, temporary)
    await assertWorkspaceRoot(root)
    const currentParent = await verifiedParent(root, initial.resource)
    if (!sameIdentity(parent.identity, currentParent.identity))
      throw new WorkspaceWriteError('resource_forbidden')
    const current = await readWorkspaceTextForSave(root, targetPath)
    if (
      !sameIdentity(initial.resource.identity, current.resource.identity) ||
      current.hash !== baseHash
    )
      throw new WorkspaceWriteError('stale_file')
    const currentStats = await fs.lstat(current.resource.targetPath)
    if (currentStats.isSymbolicLink() || !currentStats.isFile())
      throw new WorkspaceWriteError('resource_forbidden')
    // Keep staging private while bytes are written, then retain only ordinary
    // permission bits from the verified target. This deliberately drops special bits.
    await temporary.chmod(currentStats.mode & 0o777)
    await temporary.sync()
    await verifyTemporaryFile(temporaryPath, temporary)
    await temporary.close()
    temporary = null
    // Recheck canonical project/trust authority, then re-read after that async
    // boundary so a Desktop edit cannot be hidden by the authorization lookup.
    await beforeRename?.()
    const finalCurrent = await readWorkspaceTextForSave(root, targetPath)
    if (
      !sameIdentity(current.resource.identity, finalCurrent.resource.identity) ||
      finalCurrent.hash !== baseHash
    )
      throw new WorkspaceWriteError('stale_file')
    // The caller's synchronous generation/scope guard is intentionally last.
    // Node cannot cancel an already-issued rename on Windows.
    beforeCommit?.()
    renameAttempted = true
    await fs.rename(temporaryPath, current.resource.targetPath)
    temporaryPath = null
    const written = await readWorkspaceTextForSave(root, current.resource.targetPath)
    if (written.hash !== finalHash || written.bytes.byteLength !== bytes.byteLength)
      throw new WorkspaceWriteError('request_outcome_unknown', true)
    return written
  } catch (error) {
    const typed = toWriteError(error)
    if (renameAttempted || typed.uncertain)
      throw new WorkspaceWriteError('request_outcome_unknown', true)
    throw typed
  } finally {
    await temporary?.close().catch(() => undefined)
    if (temporaryPath) await fs.rm(temporaryPath, { force: true }).catch(() => undefined)
  }
}
