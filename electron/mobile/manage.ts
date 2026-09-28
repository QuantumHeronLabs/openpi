import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { SessionManager } from '@earendil-works/pi-coding-agent'
import type { MobileThreadMode } from '../../src/lib/mobile'
import {
  createWorktree,
  generateWorktreePath,
  getCurrentBranch,
  removeWorktree,
} from '../git/worktree'

/** Main-owned persistence helpers for remote chat organization. */
export function createInactiveSession(workspacePath: string, title?: string): string {
  const pending = SessionManager.create(workspacePath)
  const sessionPath = pending.getSessionFile()
  if (!sessionPath) throw new Error('thread unavailable')

  // Pi intentionally defers writing brand-new sessions until an assistant
  // response exists. Mobile needs a stable, indexable thread before its first
  // prompt, so create an empty file and let Pi materialize its valid header.
  fs.closeSync(fs.openSync(sessionPath, 'wx'))
  const persisted = SessionManager.open(sessionPath, undefined, workspacePath)
  persisted.appendSessionInfo((title?.trim() || 'New chat').slice(0, 256))
  return sessionPath
}

export function forkInactiveSession(sessionPath: string): string {
  try {
    const source = SessionManager.open(sessionPath)
    const leafId = source.getLeafId()
    if (!leafId) throw new Error('thread unavailable')
    const forked = source.createBranchedSession(leafId)
    if (!forked) throw new Error('thread unavailable')
    return forked
  } catch {
    throw new Error('thread unavailable')
  }
}

export function renameInactiveSession(sessionPath: string, title: string): void {
  SessionManager.open(sessionPath).appendSessionInfo(title)
}

export function setInactiveSessionMode(sessionPath: string, mode: MobileThreadMode): void {
  try {
    SessionManager.open(sessionPath).appendCustomEntry('openpi-mobile-mode', {
      version: 1,
      mode,
    })
  } catch {
    throw new Error('thread unavailable')
  }
}

export function readInactiveSessionId(sessionPath: string): string {
  try {
    const header = JSON.parse(fs.readFileSync(sessionPath, 'utf8').split('\n', 1)[0]) as unknown
    if (
      typeof header === 'object' &&
      header !== null &&
      'id' in header &&
      typeof header.id === 'string' &&
      header.id.length > 0
    )
      return header.id
  } catch {
    // Fall through to a sanitized error.
  }
  throw new Error('thread unavailable')
}

export async function createInactiveWorktreeSession(
  workspacePath: string,
  title: string | undefined,
  baseBranch?: string
): Promise<string> {
  const worktreePath = generateWorktreePath(workspacePath, randomUUID())
  const branch = baseBranch ?? (await getCurrentBranch(workspacePath))
  await createWorktree({ repoPath: workspacePath, baseBranch: branch, worktreePath })
  try {
    return createInactiveSession(worktreePath, title)
  } catch (error) {
    await removeWorktree(workspacePath, worktreePath)
    throw error
  }
}

export interface MobileSessionManagement {
  create(
    workspacePath: string,
    title?: string,
    mode?: 'ask' | 'plan' | 'goal',
    checkout?: 'current' | 'worktree'
  ): Promise<string> | string
  setPinned(sessionPath: string, pinned: boolean): void
  setArchived(sessionPath: string, archived: boolean): Promise<void> | void
  refresh(): Promise<void> | void
}
