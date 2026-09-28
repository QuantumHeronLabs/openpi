import { randomUUID } from 'node:crypto'
import type { MobileGitArea, MobileGitChange, MobileGitChangeStatus } from '../../src/lib/mobile/v2'
import { MOBILE_GIT_STATUS_PAGE_SIZE } from '../../src/lib/mobile/v2'
import { GitReadError } from './gitErrors'

const ENTRY_TTL_MS = 5 * 60_000
export const MOBILE_GIT_MAX_CHANGE_BINDINGS = 4_000
export const MOBILE_GIT_MAX_CURSOR_BINDINGS = 512

export interface MobileGitChangeBinding extends MobileGitChange {
  deviceId: string
  projectId: string
  rootKey: string
  statusRevision: string
  targetPath: string
  sourceHash: string
  expiresAt: number
}

export interface CreateGitChangeBinding {
  deviceId: string
  projectId: string
  rootKey: string
  statusRevision: string
  targetPath: string
  sourceHash: string
  displayPath: string
  status: MobileGitChangeStatus
  area: MobileGitArea
  addedLines: number
  removedLines: number
  diffAvailable: boolean
}

interface GitCursor {
  cursorId: string
  deviceId: string
  projectId: string
  rootKey: string
  area: MobileGitArea
  statusRevision: string
  changeIds: string[]
  nextIndex: number
  expiresAt: number
}

export interface GitCursorPage {
  changeIds: string[]
  nextCursor: string | null
}

/** Short-lived, device-bound review handles; target paths never leave Electron main. */
export class MobileGitStore {
  private readonly changes = new Map<string, MobileGitChangeBinding>()
  private readonly cursors = new Map<string, GitCursor>()

  remember(input: CreateGitChangeBinding, now = Date.now()): MobileGitChangeBinding {
    this.purge(now)
    this.trimToCapacity(this.changes, MOBILE_GIT_MAX_CHANGE_BINDINGS)
    const binding: MobileGitChangeBinding = {
      changeId: randomUUID(),
      ...input,
      expiresAt: now + ENTRY_TTL_MS,
    }
    this.changes.set(binding.changeId, binding)
    return binding
  }

  firstPage(
    deviceId: string,
    projectId: string,
    rootKey: string,
    area: MobileGitArea,
    statusRevision: string,
    changeIds: string[],
    now = Date.now()
  ): GitCursorPage {
    return this.page(
      {
        deviceId,
        projectId,
        rootKey,
        area,
        statusRevision,
        changeIds,
        nextIndex: 0,
      },
      now
    )
  }

  takeCursor(
    cursorId: string,
    expected: {
      deviceId: string
      projectId: string
      rootKey: string
      area: MobileGitArea
      statusRevision: string
    },
    now = Date.now()
  ): GitCursorPage {
    this.purge(now)
    const cursor = this.cursors.get(cursorId)
    if (!cursor) throw new GitReadError('resource_unavailable')
    if (cursor.deviceId !== expected.deviceId || cursor.projectId !== expected.projectId)
      throw new GitReadError('resource_forbidden')
    if (
      cursor.rootKey !== expected.rootKey ||
      cursor.area !== expected.area ||
      cursor.statusRevision !== expected.statusRevision
    )
      throw new GitReadError('stale_git')
    this.cursors.delete(cursorId)
    return this.page(cursor, now)
  }

  requireChange(
    changeId: string,
    expected: {
      deviceId: string
      projectId: string
      rootKey: string
      statusRevision: string
    },
    now = Date.now()
  ): MobileGitChangeBinding {
    this.purge(now)
    const change = this.changes.get(changeId)
    if (!change) throw new GitReadError('resource_unavailable')
    if (change.deviceId !== expected.deviceId || change.projectId !== expected.projectId)
      throw new GitReadError('resource_forbidden')
    if (change.rootKey !== expected.rootKey || change.statusRevision !== expected.statusRevision)
      throw new GitReadError('stale_git')
    return change
  }

  clearDevice(deviceId: string): void {
    for (const [changeId, change] of this.changes)
      if (change.deviceId === deviceId) this.changes.delete(changeId)
    for (const [cursorId, cursor] of this.cursors)
      if (cursor.deviceId === deviceId) this.cursors.delete(cursorId)
  }

  private page(source: Omit<GitCursor, 'cursorId' | 'expiresAt'>, now: number): GitCursorPage {
    const changeIds = source.changeIds.slice(
      source.nextIndex,
      source.nextIndex + MOBILE_GIT_STATUS_PAGE_SIZE
    )
    const nextIndex = source.nextIndex + changeIds.length
    const nextCursor =
      nextIndex < source.changeIds.length
        ? this.rememberCursor({ ...source, nextIndex }, now)
        : null
    return { changeIds, nextCursor }
  }

  private rememberCursor(source: Omit<GitCursor, 'cursorId' | 'expiresAt'>, now: number): string {
    this.purge(now)
    this.trimToCapacity(this.cursors, MOBILE_GIT_MAX_CURSOR_BINDINGS)
    const cursorId = randomUUID()
    this.cursors.set(cursorId, { ...source, cursorId, expiresAt: now + ENTRY_TTL_MS })
    return cursorId
  }

  private purge(now: number): void {
    for (const [changeId, change] of this.changes)
      if (change.expiresAt <= now) this.changes.delete(changeId)
    for (const [cursorId, cursor] of this.cursors)
      if (cursor.expiresAt <= now) this.cursors.delete(cursorId)
  }

  /** Eviction is fail-closed: an evicted opaque handle is simply unavailable. */
  private trimToCapacity<Value>(entries: Map<string, Value>, maximum: number): void {
    while (entries.size >= maximum) {
      const oldest = entries.keys().next().value
      if (typeof oldest !== 'string') return
      entries.delete(oldest)
    }
  }
}
