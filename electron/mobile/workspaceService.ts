import path from 'node:path'
import type { RemoteConnectionManager } from '../remote/connectionManager'
import type { MobileProjectRef, MobileStore } from './store'
import { MobileWorkspaceReads } from './workspaceReads'
import { MobileWorkspaceUploads } from './workspaceUploads'
import { MobileWorkspaceWrites } from './workspaceWrites'

export interface MobileWorkspaceServiceDeps {
  store: MobileStore
  getProjects: () => MobileProjectRef[]
  isWorkspaceTrusted: (workspacePath: string) => boolean
  getRemoteConnections: () => RemoteConnectionManager | null
  uploadRoot: string
}

export interface MobileWorkspaceWriteCloser {
  close(): Promise<void>
}

export interface MobileWorkspaceUploadCloser {
  close(): Promise<void>
}

/** Drains save mutations before staged source cleanup can release the backing store. */
export async function closeMobileWorkspaceService(
  writes: MobileWorkspaceWriteCloser,
  uploads: MobileWorkspaceUploadCloser
): Promise<void> {
  await writes.close()
  await uploads.close()
}

/** Keeps read and write authorities separate while giving main one lifecycle owner. */
export class MobileWorkspaceService {
  readonly reads: MobileWorkspaceReads
  readonly writes: MobileWorkspaceWrites
  private readonly uploads: MobileWorkspaceUploads
  private readonly store: MobileStore

  constructor(deps: MobileWorkspaceServiceDeps) {
    this.store = deps.store
    this.uploads = new MobileWorkspaceUploads(
      path.join(deps.uploadRoot, 'workspace-saves'),
      deps.store.saves
    )
    this.reads = new MobileWorkspaceReads({
      resources: deps.store.resources,
      getProjects: deps.getProjects,
      isWorkspaceTrusted: deps.isWorkspaceTrusted,
      getRemoteConnections: deps.getRemoteConnections,
    })
    this.writes = new MobileWorkspaceWrites({
      resources: deps.store.resources,
      getProjects: deps.getProjects,
      getDevice: (deviceId) => deps.store.scopes.getDevice(deviceId),
      isWorkspaceTrusted: deps.isWorkspaceTrusted,
      saves: deps.store.saves,
      uploads: this.uploads,
    })
  }

  clearDevice(deviceId: string): void {
    this.reads.clearDevice(deviceId)
    this.store.resources.clearDevice(deviceId)
    void this.writes.clearDevice(deviceId)
  }

  async close(): Promise<void> {
    await closeMobileWorkspaceService(this.writes, this.uploads)
  }
}
