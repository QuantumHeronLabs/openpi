import { randomUUID } from 'node:crypto'
import type { MobileWorkspaceSearchResult } from '../../src/lib/mobile/workspace'
import type { WorkspaceTreeCursor } from './workspaceAdapter'
import { WorkspaceReadError } from './workspaceErrors'

const PAGE_TTL_MS = 5 * 60_000
const MAX_PAGES = 512
const MAX_TREE_HANDLES = 64

interface TreePage {
  kind: 'tree'
  deviceId: string
  projectId: string
  directoryId: string | null
  cursor: WorkspaceTreeCursor
  expiresAt: number
}

interface SearchPage {
  kind: 'search'
  deviceId: string
  projectId: string
  query: string
  items: MobileWorkspaceSearchResult[]
  offset: number
  truncated: boolean
  expiresAt: number
}

type WorkspacePage = TreePage | SearchPage
type NewWorkspacePage = Omit<TreePage, 'expiresAt'> | Omit<SearchPage, 'expiresAt'>

/** Process-local opaque cursors; tree cursors retain bounded main-owned directory handles. */
export class WorkspacePages {
  private readonly pages = new Map<string, WorkspacePage>()
  private readonly expirations = new Map<string, ReturnType<typeof setTimeout>>()

  createTree(page: Omit<TreePage, 'kind' | 'expiresAt'>): string {
    return this.put({ ...page, kind: 'tree' })
  }

  takeTree(
    cursor: string,
    deviceId: string,
    projectId: string,
    directoryId: string | null | undefined
  ): TreePage {
    const page = this.get(cursor, deviceId, projectId)
    if (page.kind !== 'tree' || (directoryId !== undefined && page.directoryId !== directoryId))
      throw new WorkspaceReadError('resource_unavailable')
    this.detach(cursor)
    return page
  }

  createSearch(page: Omit<SearchPage, 'kind' | 'expiresAt'>): string {
    return this.put({ ...page, kind: 'search' })
  }

  search(cursor: string, deviceId: string, projectId: string): SearchPage {
    const page = this.get(cursor, deviceId, projectId)
    if (page.kind !== 'search') throw new WorkspaceReadError('search_cancelled')
    return page
  }

  clearDevice(deviceId: string): void {
    for (const [cursor, page] of this.pages)
      if (page.deviceId === deviceId) this.remove(cursor, page)
  }

  private put(page: NewWorkspacePage): string {
    this.prune()
    const cursor = randomUUID()
    const expiresAt = Date.now() + PAGE_TTL_MS
    const stored: WorkspacePage =
      page.kind === 'tree' ? { ...page, expiresAt } : { ...page, expiresAt }
    this.pages.set(cursor, stored)
    const expiration = setTimeout(() => {
      const active = this.pages.get(cursor)
      if (active === stored) this.remove(cursor, active)
    }, PAGE_TTL_MS)
    expiration.unref?.()
    this.expirations.set(cursor, expiration)
    this.limitTreeHandles(cursor)
    while (this.pages.size > MAX_PAGES) {
      const oldest = this.pages.entries().next().value
      if (!oldest) break
      this.remove(oldest[0], oldest[1])
    }
    return cursor
  }

  private limitTreeHandles(newestCursor: string): void {
    let handles = 0
    for (const page of this.pages.values()) if (page.kind === 'tree') handles += 1
    for (const [cursor, page] of this.pages) {
      if (handles <= MAX_TREE_HANDLES) return
      if (cursor === newestCursor || page.kind !== 'tree') continue
      this.remove(cursor, page)
      handles -= 1
    }
  }

  private get(cursor: string, deviceId: string, projectId: string): WorkspacePage {
    this.prune()
    const page = this.pages.get(cursor)
    if (!page || page.deviceId !== deviceId || page.projectId !== projectId)
      throw new WorkspaceReadError('resource_unavailable')
    return page
  }

  private prune(now = Date.now()): void {
    for (const [cursor, page] of this.pages) if (page.expiresAt <= now) this.remove(cursor, page)
  }

  private remove(cursor: string, page: WorkspacePage): void {
    const expiration = this.expirations.get(cursor)
    if (expiration) clearTimeout(expiration)
    this.expirations.delete(cursor)
    this.pages.delete(cursor)
    if (page.kind === 'tree') void page.cursor.close()
  }

  private detach(cursor: string): void {
    const expiration = this.expirations.get(cursor)
    if (expiration) clearTimeout(expiration)
    this.expirations.delete(cursor)
    this.pages.delete(cursor)
  }
}
