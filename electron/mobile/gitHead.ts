import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { GitReadError } from './gitErrors'
import { runMobileGit } from './gitProcess'
import { assertLocalGitRepository } from './localGit'
import type { WorkspaceRoot } from './workspaceIdentity'
import { isWithinWorkspace } from './workspaceSafety'

const MOBILE_GIT_HEAD_PATH_BYTES = 4 * 1024
const MOBILE_GIT_HEAD_OPTIONS = ['--no-optional-locks', '--no-pager'] as const

/**
 * Holds Git's HEAD lock while a caller rechecks and advances the currently
 * selected branch. This makes a normal Git checkout fail rather than letting
 * it redirect a reviewed ref update to an old branch.
 */
export async function withMobileGitHeadLock<T>(
  root: WorkspaceRoot,
  work: () => Promise<T>
): Promise<T> {
  const lockPath = `${await mobileGitHeadPath(root)}.lock`
  let handle: fs.FileHandle
  try {
    handle = await fs.open(lockPath, 'wx', 0o600)
  } catch {
    throw new GitReadError('project_unavailable')
  }
  try {
    await assertLocalGitRepository(root)
    return await work()
  } finally {
    await handle.close().catch(() => undefined)
    await fs.unlink(lockPath).catch(() => undefined)
  }
}

/** Creates a detached Git context that shares only the trusted repository refs. */
export async function createMobileGitRefContext(
  root: WorkspaceRoot,
  expectedHead: string | 'unborn'
): Promise<string> {
  const commonDirectory = await mobileGitCommonDirectory(root)
  const context = await fs.mkdtemp(path.join(os.tmpdir(), 'openpi-mobile-git-ref-'))
  try {
    await Promise.all([
      fs.writeFile(
        path.join(context, 'HEAD'),
        expectedHead === 'unborn'
          ? `ref: refs/heads/openpi-mobile-unborn-${randomUUID()}\n`
          : `${expectedHead}\n`,
        'utf8'
      ),
      fs.writeFile(path.join(context, 'commondir'), `${commonDirectory}\n`, 'utf8'),
    ])
    return context
  } catch {
    await fs.rm(context, { force: true, recursive: true }).catch(() => undefined)
    throw new GitReadError('project_unavailable')
  }
}

export async function removeMobileGitRefContext(context: string): Promise<void> {
  await fs.rm(context, { force: true, recursive: true }).catch(() => undefined)
}

async function mobileGitHeadPath(root: WorkspaceRoot): Promise<string> {
  await assertLocalGitRepository(root)
  const result = await runMobileGit(
    root.canonicalPath,
    [...MOBILE_GIT_HEAD_OPTIONS, 'rev-parse', '--git-path', 'HEAD'],
    MOBILE_GIT_HEAD_PATH_BYTES
  )
  let reported: string
  try {
    reported = new TextDecoder('utf-8', { fatal: true }).decode(result.stdout).trim()
  } catch {
    throw new GitReadError('project_unavailable')
  }
  const headPath = path.resolve(root.canonicalPath, reported)
  try {
    const stats = await fs.lstat(headPath)
    if (!reported || stats.isSymbolicLink() || !stats.isFile())
      throw new GitReadError('project_unavailable')
    if (!isWithinWorkspace(root.canonicalPath, headPath))
      throw new GitReadError('origin_unavailable')
    return headPath
  } catch (error) {
    if (error instanceof GitReadError) throw error
    throw new GitReadError('project_unavailable')
  }
}

async function mobileGitCommonDirectory(root: WorkspaceRoot): Promise<string> {
  await assertLocalGitRepository(root)
  const result = await runMobileGit(
    root.canonicalPath,
    [...MOBILE_GIT_HEAD_OPTIONS, 'rev-parse', '--git-common-dir'],
    MOBILE_GIT_HEAD_PATH_BYTES
  )
  let reported: string
  try {
    reported = new TextDecoder('utf-8', { fatal: true }).decode(result.stdout).trim()
  } catch {
    throw new GitReadError('project_unavailable')
  }
  const commonDirectory = path.resolve(root.canonicalPath, reported)
  try {
    const canonical = await fs.realpath(commonDirectory)
    if (!reported || !isWithinWorkspace(root.canonicalPath, canonical))
      throw new GitReadError('origin_unavailable')
    return canonical
  } catch (error) {
    if (error instanceof GitReadError) throw error
    throw new GitReadError('project_unavailable')
  }
}
