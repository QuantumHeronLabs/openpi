import type {
  MobileV2RequestPayload,
  MobileWorkspaceCapability,
  MobileWorkspaceFileRead,
  MobileWorkspaceResource,
  MobileWorkspaceSearchPage,
  MobileWorkspaceSearchResult,
  MobileWorkspaceTreePage,
} from '../../src/lib/mobile/v2'
import {
  MOBILE_WORKSPACE_SEARCH_PAGE_SIZE,
  MOBILE_WORKSPACE_TREE_PAGE_SIZE,
  mobileWorkspaceFileReadSchema,
  mobileWorkspaceSearchPageSchema,
  mobileWorkspaceTreePageSchema,
} from '../../src/lib/mobile/v2'
import type { RemoteConnectionManager } from '../remote/connectionManager'
import { LocalWorkspaceAdapter } from './localWorkspace'
import type {
  MobileWorkspaceResourceRecord,
  MobileWorkspaceResourceRegistry,
} from './resourceStore'
import type { MobileDevice, MobileProjectRef } from './store'
import type {
  WorkspaceAdapter,
  WorkspaceDiscoveredResource,
  WorkspaceTreeCursor,
} from './workspaceAdapter'
import { WorkspaceReadError } from './workspaceErrors'
import type { WorkspaceRoot } from './workspaceIdentity'
import { WorkspacePages } from './workspacePages'

type WorkspacePayload = Extract<
  MobileV2RequestPayload,
  { op: 'workspace.tree' | 'workspace.search' | 'workspace.file.read' }
>
const workspaceCapabilities: MobileWorkspaceCapability[] = ['tree', 'search', 'file.read']

interface PreparedWorkspace {
  project: MobileProjectRef
  root: WorkspaceRoot
  adapter: WorkspaceAdapter
}

export interface MobileWorkspaceReadsDeps {
  resources: MobileWorkspaceResourceRegistry
  getProjects: () => MobileProjectRef[]
  isWorkspaceTrusted: (workspacePath: string) => boolean
  getRemoteConnections: () => RemoteConnectionManager | null
}

/** Main-owned bounded workspace reads; it neither reads nor changes UI selection. */
export class MobileWorkspaceReads {
  private readonly local = new LocalWorkspaceAdapter()
  private readonly pages = new WorkspacePages()
  private readonly searches = new Map<string, AbortController>()

  constructor(private readonly deps: MobileWorkspaceReadsDeps) {}

  capabilities(device: MobileDevice, project: MobileProjectRef): MobileWorkspaceCapability[] {
    if (
      !device.scopes.includes('workspace:read') ||
      !this.isLocal(project) ||
      project.available === false ||
      !this.deps.isWorkspaceTrusted(project.workspacePath)
    )
      return []
    return [...workspaceCapabilities]
  }

  async dispatch(device: MobileDevice, payload: WorkspacePayload): Promise<unknown> {
    switch (payload.op) {
      case 'workspace.tree':
        return this.tree(device, payload)
      case 'workspace.search':
        return this.search(device, payload)
      case 'workspace.file.read':
        return this.read(device, payload)
      default: {
        const _exhaustive: never = payload
        return _exhaustive
      }
    }
  }

  clearDevice(deviceId: string): void {
    this.pages.clearDevice(deviceId)
    this.searches.get(deviceId)?.abort()
    this.searches.delete(deviceId)
  }

  private async tree(
    device: MobileDevice,
    payload: Extract<WorkspacePayload, { op: 'workspace.tree' }>
  ): Promise<MobileWorkspaceTreePage> {
    const workspace = await this.prepareProject(device, payload.projectId)
    let directoryId = payload.directoryId ?? null
    let cursor: WorkspaceTreeCursor
    if (payload.cursor) {
      const page = this.pages.takeTree(
        payload.cursor,
        device.deviceId,
        workspace.project.projectId,
        payload.directoryId
      )
      directoryId = page.directoryId
      cursor = page.cursor
    } else {
      const directory = directoryId
        ? this.requireResource(workspace.project, directoryId, 'directory')
        : null
      cursor = await workspace.adapter.openTree(workspace.root, directory)
    }
    try {
      const page = await cursor.next(MOBILE_WORKSPACE_TREE_PAGE_SIZE)
      const items = page.items.map((resource) => this.projectResource(workspace.project, resource))
      const nextCursor = page.hasMore
        ? this.pages.createTree({
            deviceId: device.deviceId,
            projectId: workspace.project.projectId,
            directoryId,
            cursor,
          })
        : null
      if (!page.hasMore) await cursor.close()
      return mobileWorkspaceTreePageSchema.parse({ items, nextCursor })
    } catch (error) {
      await cursor.close()
      throw error
    }
  }

  private async search(
    device: MobileDevice,
    payload: Extract<WorkspacePayload, { op: 'workspace.search' }>
  ): Promise<MobileWorkspaceSearchPage> {
    const workspace = await this.prepareProject(device, payload.projectId)
    if (payload.cursor) {
      const page = this.pages.search(payload.cursor, device.deviceId, workspace.project.projectId)
      if (page.query !== payload.query) throw new WorkspaceReadError('search_cancelled')
      return this.searchPage(
        device,
        workspace.project,
        page.items,
        page.offset,
        page.truncated,
        page.query
      )
    }
    this.searches.get(device.deviceId)?.abort()
    const controller = new AbortController()
    this.searches.set(device.deviceId, controller)
    try {
      const result = await workspace.adapter.search(
        workspace.root,
        payload.query,
        controller.signal
      )
      const items = result.items.map((match) => ({
        resource: this.projectResource(workspace.project, match.resource),
        snippet: match.snippet,
      }))
      return this.searchPage(device, workspace.project, items, 0, result.truncated, payload.query)
    } finally {
      if (this.searches.get(device.deviceId) === controller) this.searches.delete(device.deviceId)
    }
  }

  private async read(
    device: MobileDevice,
    payload: Extract<WorkspacePayload, { op: 'workspace.file.read' }>
  ): Promise<MobileWorkspaceFileRead> {
    const workspace = await this.prepareProject(device, payload.projectId)
    const resource = this.requireResource(workspace.project, payload.resourceId, 'file')
    const chunk = await workspace.adapter.read(workspace.root, resource, payload.offset ?? 0)
    if (payload.expectedRevision && payload.expectedRevision !== chunk.revision)
      throw new WorkspaceReadError('stale_file')
    const updated = this.deps.resources.remember({
      projectId: resource.projectId,
      origin: resource.origin,
      targetPath: resource.targetPath,
      displayPath: resource.displayPath,
      kind: resource.kind,
      size: chunk.size,
      revision: chunk.revision,
    })
    this.deps.resources.markSafeRead(device.deviceId, updated)
    return mobileWorkspaceFileReadSchema.parse({
      resourceId: updated.resourceId,
      displayPath: updated.displayPath,
      content: chunk.content,
      offset: chunk.offset,
      nextOffset: chunk.nextOffset,
      size: chunk.size,
      revision: chunk.revision,
      eof: chunk.nextOffset === null,
    })
  }

  private searchPage(
    device: MobileDevice,
    project: MobileProjectRef,
    items: MobileWorkspaceSearchResult[],
    offset: number,
    truncated: boolean,
    query?: string
  ): MobileWorkspaceSearchPage {
    const pageItems = items.slice(offset, offset + MOBILE_WORKSPACE_SEARCH_PAGE_SIZE)
    const nextOffset = offset + pageItems.length
    const nextCursor =
      nextOffset < items.length && query
        ? this.pages.createSearch({
            deviceId: device.deviceId,
            projectId: project.projectId,
            query,
            items,
            offset: nextOffset,
            truncated,
          })
        : null
    return mobileWorkspaceSearchPageSchema.parse({ items: pageItems, nextCursor, truncated })
  }

  private async prepareProject(
    device: MobileDevice,
    projectId: string
  ): Promise<PreparedWorkspace> {
    const project = this.deps.getProjects().find((item) => item.projectId === projectId)
    if (!project) throw new WorkspaceReadError('project_unavailable')
    if (!device.scopes.includes('workspace:read'))
      throw new WorkspaceReadError('resource_forbidden')
    if (project.available === false) {
      if (project.executionKind === 'local' || project.executionKind === 'unavailable')
        throw new WorkspaceReadError('project_unavailable')
      throw new WorkspaceReadError('origin_unavailable')
    }
    if (!this.isLocal(project)) throw new WorkspaceReadError('origin_unavailable')
    const root = await this.local.resolveRoot(project.workspacePath)
    if (!this.deps.isWorkspaceTrusted(root.canonicalPath))
      throw new WorkspaceReadError('resource_forbidden')
    return { project, root, adapter: this.local }
  }

  private requireResource(
    project: MobileProjectRef,
    resourceId: string,
    kind: MobileWorkspaceResourceRecord['kind']
  ): MobileWorkspaceResourceRecord {
    const resource = this.deps.resources.get(project.projectId, resourceId)
    if (!resource || resource.kind !== kind) throw new WorkspaceReadError('resource_unavailable')
    return resource
  }

  private isLocal(project: MobileProjectRef): boolean {
    return (
      (project.executionKind === 'local' || project.executionKind === undefined) &&
      !project.workspacePath.toLocaleLowerCase().startsWith('ssh://')
    )
  }

  private projectResource(
    project: MobileProjectRef,
    resource: WorkspaceDiscoveredResource
  ): MobileWorkspaceResource {
    const record = this.deps.resources.remember({
      projectId: project.projectId,
      origin: 'local',
      targetPath: resource.targetPath,
      displayPath: resource.displayPath,
      kind: resource.kind,
      size: resource.size,
    })
    return {
      resourceId: record.resourceId,
      displayPath: record.displayPath,
      kind: record.kind,
      ...(record.size === null ? {} : { size: record.size }),
      capabilities: record.kind === 'directory' ? ['tree'] : resource.readable ? ['read'] : [],
    }
  }
}
