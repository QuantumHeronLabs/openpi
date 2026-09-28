import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import fsPromises from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  MobileWorkspaceResourceInput,
  MobileWorkspaceResourceRecord,
  MobileWorkspaceResourceRegistry,
} from '../electron/mobile/resourceStore'
import type { MobileDevice, MobileProjectRef } from '../electron/mobile/store'
import {
  assertWorkspaceRoot,
  openVerifiedWorkspaceFile,
  resolveWorkspaceResource,
  resolveWorkspaceRoot,
} from '../electron/mobile/workspaceIdentity'
import { MobileWorkspaceReads } from '../electron/mobile/workspaceReads'
import {
  mobileWorkspaceSearchPageSchema,
  mobileWorkspaceTreePageSchema,
} from '../src/lib/mobile/v2'

const paths: string[] = []
const device: MobileDevice = {
  deviceId: '11111111-1111-4111-8111-111111111111',
  displayName: 'Security test phone',
  scopes: ['workspace:read'],
  revoked: false,
  lastSeenAt: null,
}

class MemoryResources implements MobileWorkspaceResourceRegistry {
  private readonly records = new Map<string, MobileWorkspaceResourceRecord>()
  private readonly ids = new Map<string, string>()

  remember(input: MobileWorkspaceResourceInput): MobileWorkspaceResourceRecord {
    const key = `${input.projectId}:${input.targetPath}`
    const resourceId = this.ids.get(key) ?? randomUUID()
    const record: MobileWorkspaceResourceRecord = {
      resourceId,
      projectId: input.projectId,
      origin: input.origin,
      targetPath: input.targetPath,
      displayPath: input.displayPath,
      kind: input.kind,
      size: input.size ?? null,
      revision: input.revision ?? null,
    }
    this.ids.set(key, resourceId)
    this.records.set(resourceId, record)
    return record
  }

  get(projectId: string, resourceId: string): MobileWorkspaceResourceRecord | null {
    const record = this.records.get(resourceId)
    return record?.projectId === projectId ? record : null
  }

  markSafeRead(_deviceId: string, _resource: MobileWorkspaceResourceRecord): void {}

  getOwned(
    _deviceId: string,
    projectId: string,
    resourceId: string
  ): MobileWorkspaceResourceRecord | null {
    return this.get(projectId, resourceId)
  }

  clearDevice(_deviceId: string): void {}
}

function createHarness(workspacePath?: string) {
  const root = workspacePath ?? fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mobile-security-'))
  if (!workspacePath) paths.push(root)
  const project: MobileProjectRef = {
    projectId: '22222222-2222-4222-8222-222222222222',
    workspacePath: root,
    displayName: 'Workspace',
    executionKind: 'local',
    available: true,
  }
  const resources = new MemoryResources()
  return {
    root,
    project,
    resources,
    reads: new MobileWorkspaceReads({
      resources,
      getProjects: () => [project],
      isWorkspaceTrusted: () => true,
      getRemoteConnections: () => null,
    }),
  }
}

function resourceId(
  page: ReturnType<typeof mobileWorkspaceTreePageSchema.parse>,
  displayPath: string
) {
  const resource = page.items.find((item) => item.displayPath === displayPath)
  if (!resource) throw new Error(`missing ${displayPath}`)
  return resource.resourceId
}

afterEach(() => {
  vi.restoreAllMocks()
  for (const target of paths.splice(0)) {
    try {
      if (fs.lstatSync(target).isSymbolicLink()) fs.unlinkSync(target)
      else fs.rmSync(target, { force: true, recursive: true })
    } catch {
      // Temporary test paths may have been removed by an adversarial swap.
    }
  }
})

describe('mobile workspace read hardening', () => {
  it('hides sensitive names and never projects credential-bearing ordinary config text', async () => {
    const { root, project, reads } = createHarness()
    fs.writeFileSync(path.join(root, '.netrc'), 'machine example login user password private')
    fs.writeFileSync(path.join(root, 'app-secrets.json'), '{"token":"private-never-mobile"}')
    fs.writeFileSync(path.join(root, 'settings.json'), '{"client_secret":"private-never-mobile"}')
    fs.writeFileSync(
      path.join(root, 'session.json'),
      '{"refresh_token":"x","credential_token":"y"}'
    )
    fs.writeFileSync(path.join(root, 'service.yaml'), 'password: x')
    fs.writeFileSync(path.join(root, 'redaction.txt'), '[REDACTED]')
    fs.writeFileSync(path.join(root, 'visible.txt'), 'ordinary mobile-safe text')
    const tree = mobileWorkspaceTreePageSchema.parse(
      await reads.dispatch(device, { op: 'workspace.tree', projectId: project.projectId })
    )
    expect(tree.items.map((item) => item.displayPath)).not.toEqual(
      expect.arrayContaining(['.netrc', 'app-secrets.json'])
    )
    for (const name of ['settings.json', 'session.json', 'service.yaml', 'redaction.txt']) {
      await expect(
        reads.dispatch(device, {
          op: 'workspace.file.read',
          projectId: project.projectId,
          resourceId: resourceId(tree, name),
        })
      ).rejects.toMatchObject({ code: 'resource_forbidden' })
    }
    const search = mobileWorkspaceSearchPageSchema.parse(
      await reads.dispatch(device, {
        op: 'workspace.search',
        projectId: project.projectId,
        query: 'private-never-mobile',
      })
    )
    expect(JSON.stringify(search)).not.toContain('private-never-mobile')
    expect(search.items).toEqual([])
  })

  it('forbids a workspace rooted at .git', async () => {
    const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mobile-git-root-'))
    paths.push(parent)
    const gitRoot = path.join(parent, '.git')
    fs.mkdirSync(gitRoot)
    fs.writeFileSync(path.join(gitRoot, 'config'), '[core]')
    const { project, reads } = createHarness(gitRoot)
    await expect(
      reads.dispatch(device, { op: 'workspace.tree', projectId: project.projectId })
    ).rejects.toMatchObject({ code: 'resource_forbidden' })
  })

  it('binds the trust decision to the canonical root for each dispatch', async () => {
    const { root, project, resources } = createHarness()
    const canonicalRoot = fs.realpathSync(root)
    const trustedPaths: string[] = []
    const reads = new MobileWorkspaceReads({
      resources,
      getProjects: () => [project],
      isWorkspaceTrusted: (workspacePath) => {
        trustedPaths.push(workspacePath)
        return workspacePath === canonicalRoot
      },
      getRemoteConnections: () => null,
    })
    await reads.dispatch(device, { op: 'workspace.tree', projectId: project.projectId })
    expect(trustedPaths).toEqual([canonicalRoot])
  })

  it('rejects a trusted workspace root replaced by a junction', async () => {
    const { root, project, reads } = createHarness()
    fs.writeFileSync(path.join(root, 'safe.txt'), 'safe')
    const workspace = await resolveWorkspaceRoot(root)
    await reads.dispatch(device, { op: 'workspace.tree', projectId: project.projectId })
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mobile-outside-root-'))
    paths.push(outside)
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'private-never-mobile')
    fs.rmSync(root, { force: true, recursive: true })
    try {
      fs.symlinkSync(outside, root, 'junction')
    } catch {
      return
    }
    await expect(assertWorkspaceRoot(workspace)).rejects.toMatchObject({
      code: 'resource_forbidden',
    })
    await expect(
      reads.dispatch(device, { op: 'workspace.tree', projectId: project.projectId })
    ).rejects.toMatchObject({ code: 'resource_forbidden' })
  })

  it('rejects a validation-to-open link swap before any file bytes are returned', async () => {
    const { root } = createHarness()
    const safe = path.join(root, 'safe.txt')
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mobile-outside-file-'))
    paths.push(outside)
    const secret = path.join(outside, 'secret.txt')
    fs.writeFileSync(safe, 'safe')
    fs.writeFileSync(secret, 'private-never-mobile')
    const workspace = await resolveWorkspaceRoot(root)
    const resource = await resolveWorkspaceResource(workspace, safe, 'file')
    fs.rmSync(safe)
    try {
      fs.symlinkSync(secret, safe, 'file')
    } catch {
      return
    }
    await expect(openVerifiedWorkspaceFile(workspace, resource)).rejects.toMatchObject({
      code: 'resource_forbidden',
    })
  })

  it('uses one retained directory handle across cursor pages instead of rescanning offsets', async () => {
    const { root, project, reads } = createHarness()
    for (let index = 0; index < 205; index += 1)
      fs.writeFileSync(path.join(root, `item-${String(index).padStart(3, '0')}.txt`), 'safe')
    const opendir = vi.spyOn(fsPromises, 'opendir')
    const first = mobileWorkspaceTreePageSchema.parse(
      await reads.dispatch(device, { op: 'workspace.tree', projectId: project.projectId })
    )
    const cursor = first.nextCursor
    if (!cursor) throw new Error('expected continuation cursor')
    await expect(
      reads.dispatch(
        { ...device, deviceId: '33333333-3333-4333-8333-333333333333' },
        { op: 'workspace.tree', projectId: project.projectId, cursor }
      )
    ).rejects.toMatchObject({ code: 'resource_unavailable' })
    const second = mobileWorkspaceTreePageSchema.parse(
      await reads.dispatch(device, { op: 'workspace.tree', projectId: project.projectId, cursor })
    )
    const finalCursor = second.nextCursor
    if (!finalCursor) throw new Error('expected final continuation cursor')
    const final = mobileWorkspaceTreePageSchema.parse(
      await reads.dispatch(device, {
        op: 'workspace.tree',
        projectId: project.projectId,
        cursor: finalCursor,
      })
    )
    expect(first.items).toHaveLength(100)
    expect(second.items).toHaveLength(100)
    expect(final.items).toHaveLength(5)
    expect(opendir).toHaveBeenCalledTimes(1)
    await expect(
      reads.dispatch(device, { op: 'workspace.tree', projectId: project.projectId, cursor })
    ).rejects.toMatchObject({ code: 'resource_unavailable' })
  })
})
