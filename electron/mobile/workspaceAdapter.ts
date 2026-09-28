import type { MobileWorkspaceResourceKind } from '../../src/lib/mobile/workspace'
import type { WorkspaceRoot } from './workspaceIdentity'

export interface WorkspaceResourceTarget {
  targetPath: string
  displayPath: string
  kind: MobileWorkspaceResourceKind
  size: number | null
  revision: string | null
}

export interface WorkspaceDiscoveredResource {
  targetPath: string
  displayPath: string
  kind: MobileWorkspaceResourceKind
  size?: number
  readable: boolean
}

export interface WorkspaceSearchMatch {
  resource: WorkspaceDiscoveredResource
  snippet: string
}

export interface WorkspaceTreeResults {
  items: WorkspaceDiscoveredResource[]
  hasMore: boolean
}

/** A server-owned directory handle. It never leaves Electron main or the page store. */
export interface WorkspaceTreeCursor {
  next(limit: number): Promise<WorkspaceTreeResults>
  close(): Promise<void>
}

export interface WorkspaceSearchResults {
  items: WorkspaceSearchMatch[]
  truncated: boolean
}

export interface WorkspaceFileChunk {
  content: string
  offset: number
  nextOffset: number | null
  size: number
  revision: string
}

export interface WorkspaceAdapter {
  openTree(
    root: WorkspaceRoot,
    directory: WorkspaceResourceTarget | null
  ): Promise<WorkspaceTreeCursor>
  search(root: WorkspaceRoot, query: string, signal: AbortSignal): Promise<WorkspaceSearchResults>
  read(
    root: WorkspaceRoot,
    resource: WorkspaceResourceTarget,
    offset: number
  ): Promise<WorkspaceFileChunk>
}
