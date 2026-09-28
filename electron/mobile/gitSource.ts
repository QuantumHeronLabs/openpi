import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { GitReadError } from './gitErrors'
import {
  assertWorkspaceRoot,
  openVerifiedWorkspaceFile,
  resolveWorkspaceResource,
  reverifyOpenWorkspaceFile,
  type WorkspaceRoot,
} from './workspaceIdentity'
import { isMobileWorkspacePathForbidden, isWithinWorkspace } from './workspaceSafety'

export const MOBILE_GIT_MAX_SOURCE_BYTES = 1024 * 1024

/** A regular worktree file captured through the verified-open boundary for index staging. */
export interface MobileGitStageSource {
  bytes: Buffer
  sha256: string
  mode: '100644' | '100755'
}

/** A source captured under the workspace identity boundary, or a verified deletion. */
export interface MobileGitStageEntry {
  displayPath: string
  source: MobileGitStageSource | null
}

/** Reads one current worktree file through the same verified-open boundary as mobile files. */
export async function readMobileGitSource(
  root: WorkspaceRoot,
  displayPath: string
): Promise<Buffer> {
  return (await readMobileGitStageSource(root, displayPath)).bytes
}

/** Captures exact reviewed bytes and executable mode without a later path-based reread. */
export async function readMobileGitStageSource(
  root: WorkspaceRoot,
  displayPath: string
): Promise<MobileGitStageSource> {
  let handle: Awaited<ReturnType<typeof fs.open>> | null = null
  try {
    const target = path.resolve(root.canonicalPath, displayPath)
    const resource = await resolveWorkspaceResource(root, target, 'file')
    handle = await openVerifiedWorkspaceFile(root, resource)
    const before = await handle.stat()
    if (before.size > MOBILE_GIT_MAX_SOURCE_BYTES) throw new GitReadError('file_too_large')
    const source = Buffer.allocUnsafe(before.size)
    let offset = 0
    while (offset < source.byteLength) {
      const { bytesRead } = await handle.read(source, offset, source.byteLength - offset, offset)
      if (bytesRead === 0) break
      offset += bytesRead
    }
    await reverifyOpenWorkspaceFile(root, resource, handle)
    const after = await handle.stat()
    if (offset !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs)
      throw new GitReadError('stale_git')
    return {
      bytes: source,
      sha256: createHash('sha256').update(source).digest('hex'),
      mode: before.mode & 0o111 ? '100755' : '100644',
    }
  } catch (error) {
    if (error instanceof GitReadError) throw error
    throw new GitReadError('resource_unavailable')
  } finally {
    await handle?.close().catch(() => undefined)
  }
}

/** Captures a regular source or proves a reviewed target remains deleted. */
export async function captureMobileGitStageEntry(
  root: WorkspaceRoot,
  displayPath: string
): Promise<MobileGitStageEntry> {
  try {
    return { displayPath, source: await readMobileGitStageSource(root, displayPath) }
  } catch (error) {
    if (await isMobileGitSourceMissing(root, displayPath)) return { displayPath, source: null }
    if (error instanceof GitReadError) throw error
    throw new GitReadError('resource_unavailable')
  }
}

/** A deletion is visible only when its parent remains canonical and the target is truly absent. */
export async function isMobileGitSourceMissing(
  root: WorkspaceRoot,
  displayPath: string
): Promise<boolean> {
  try {
    await assertWorkspaceRoot(root)
    const target = path.resolve(root.canonicalPath, displayPath)
    if (!isWithinWorkspace(root.canonicalPath, target)) return false
    const parent = await fs.realpath(path.dirname(target))
    if (
      !isWithinWorkspace(root.canonicalPath, parent) ||
      isMobileWorkspacePathForbidden(root.canonicalPath, target)
    )
      return false
    try {
      await fs.lstat(target)
      return false
    } catch (error) {
      if (!isMissingPath(error)) return false
      await assertWorkspaceRoot(root)
      return true
    }
  } catch {
    return false
  }
}

/** Re-reads a reviewed target immediately before a Git mutation without exposing its bytes. */
export async function mobileGitSourceHash(
  root: WorkspaceRoot,
  displayPath: string
): Promise<string> {
  try {
    return (await readMobileGitStageSource(root, displayPath)).sha256
  } catch (error) {
    if (await isMobileGitSourceMissing(root, displayPath)) return 'missing'
    if (error instanceof GitReadError) throw error
    throw new GitReadError('resource_unavailable')
  }
}

function isMissingPath(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}
