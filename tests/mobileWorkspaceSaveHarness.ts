import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { MobileWorkspaceResourceRecord } from '../electron/mobile/resourceStore'
import type { MobileDevice, MobileProjectRef } from '../electron/mobile/store'
import { MobileWorkspaceUploads } from '../electron/mobile/workspaceUploads'
import { MobileWorkspaceWrites } from '../electron/mobile/workspaceWrites'
import type { MobileWorkspaceResourceKind } from '../src/lib/mobile/workspace'
import { MemoryResources, MemorySaves, sha256 } from './mobileWorkspaceSaveStores'

export { sha256 } from './mobileWorkspaceSaveStores'

export const saveDevice: MobileDevice = {
  deviceId: '11111111-1111-4111-8111-111111111111',
  displayName: 'Save test phone',
  scopes: ['workspace:read', 'workspace:write'],
  revoked: false,
  lastSeenAt: null,
}

export interface SaveHarness {
  root: string
  project: MobileProjectRef
  resource: MobileWorkspaceResourceRecord
  resources: MemoryResources
  saves: MemorySaves
  uploads: MobileWorkspaceUploads
  writes: MobileWorkspaceWrites
  filePath: string
  setCurrentDevice: (device: MobileDevice | null) => void
  setTrusted: (trusted: boolean) => void
  trustCheckCount: () => number
  setTrustHooks: (
    before: ((count: number) => void) | null,
    after: ((count: number) => void) | null
  ) => void
  cleanup: () => void
}

export interface SaveHarnessOptions {
  uploadTtlMs?: number
}

export function createSaveHarness(
  content = 'before\n',
  options: SaveHarnessOptions = {}
): SaveHarness {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mobile-save-'))
  const filePath = path.join(root, 'notes.txt')
  fs.writeFileSync(filePath, content)
  const project: MobileProjectRef = {
    projectId: '22222222-2222-4222-8222-222222222222',
    workspacePath: root,
    displayName: 'Save workspace',
    executionKind: 'local',
    available: true,
  }
  const resources = new MemoryResources()
  const resource = resources.remember({
    projectId: project.projectId,
    origin: 'local',
    targetPath: filePath,
    displayPath: 'notes.txt',
    kind: 'file' as MobileWorkspaceResourceKind,
    size: Buffer.byteLength(content),
    revision: sha256(content),
  })
  resources.markSafeRead(saveDevice.deviceId, resource)
  const saves = new MemorySaves()
  const uploads = new MobileWorkspaceUploads(path.join(root, '.uploads'), saves, {
    uploadTtlMs: options.uploadTtlMs,
  })
  let currentDevice: MobileDevice | null = { ...saveDevice, scopes: [...saveDevice.scopes] }
  let trusted = true
  let trustChecks = 0
  let beforeTrustCheck: ((count: number) => void) | null = null
  let afterTrustCheck: ((count: number) => void) | null = null
  const writes = new MobileWorkspaceWrites({
    resources,
    saves,
    uploads,
    getProjects: () => [project],
    getDevice: (deviceId) =>
      currentDevice?.deviceId === deviceId
        ? { ...currentDevice, scopes: [...currentDevice.scopes] }
        : null,
    isWorkspaceTrusted: () => {
      trustChecks += 1
      beforeTrustCheck?.(trustChecks)
      const allowed = trusted
      afterTrustCheck?.(trustChecks)
      return allowed
    },
  })
  return {
    root,
    project,
    resource,
    resources,
    saves,
    uploads,
    writes,
    filePath,
    setCurrentDevice: (device) => {
      currentDevice = device
    },
    setTrusted: (value) => {
      trusted = value
    },
    trustCheckCount: () => trustChecks,
    setTrustHooks: (before, after) => {
      beforeTrustCheck = before
      afterTrustCheck = after
    },
    cleanup: () => fs.rmSync(root, { force: true, recursive: true }),
  }
}
