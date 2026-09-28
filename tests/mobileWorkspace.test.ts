import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type {
  MobileWorkspaceResourceInput,
  MobileWorkspaceResourceRecord,
  MobileWorkspaceResourceRegistry,
} from '../electron/mobile/resourceStore'
import type { MobileDevice, MobileProjectRef } from '../electron/mobile/store'
import { MobileWorkspaceReads } from '../electron/mobile/workspaceReads'
import { mobileRemoteWorkspaceAdapter } from '../electron/remote/mobileWorkspace'
import {
  mobileWorkspaceFileReadSchema,
  mobileWorkspaceSearchPageSchema,
  mobileWorkspaceTreePageSchema,
} from '../src/lib/mobile/v2'

const paths: string[] = []
const device: MobileDevice = {
  deviceId: '11111111-1111-4111-8111-111111111111',
  displayName: 'Test phone',
  scopes: ['workspace:read'],
  revoked: false,
  lastSeenAt: null,
}

class MemoryResources implements MobileWorkspaceResourceRegistry {
  private readonly byId = new Map<string, MobileWorkspaceResourceRecord>()
  private readonly byTarget = new Map<string, string>()

  remember(input: MobileWorkspaceResourceInput): MobileWorkspaceResourceRecord {
    const key = `${input.projectId}:${input.targetPath}`
    const resourceId = this.byTarget.get(key) ?? randomUUID()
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
    this.byTarget.set(key, resourceId)
    this.byId.set(resourceId, record)
    return record
  }

  get(projectId: string, resourceId: string): MobileWorkspaceResourceRecord | null {
    const record = this.byId.get(resourceId)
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

function createHarness(options: { trusted?: boolean; project?: MobileProjectRef } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mobile-workspace-'))
  paths.push(root)
  const project: MobileProjectRef = options.project ?? {
    projectId: '22222222-2222-4222-8222-222222222222',
    workspacePath: root,
    displayName: 'Workspace',
    executionKind: 'local',
    available: true,
  }
  const resources = new MemoryResources()
  let foreground = 'desktop-thread'
  const reads = new MobileWorkspaceReads({
    resources,
    getProjects: () => [project],
    isWorkspaceTrusted: () => options.trusted ?? true,
    getRemoteConnections: () => null,
  })
  return {
    root,
    project,
    resources,
    reads,
    foreground: () => foreground,
    setForeground: (value: string) => {
      foreground = value
    },
  }
}

function requireResourceId(
  page: ReturnType<typeof mobileWorkspaceTreePageSchema.parse>,
  displayPath: string
): string {
  const resource = page.items.find((item) => item.displayPath === displayPath)
  if (!resource) throw new Error(`Missing ${displayPath}`)
  return resource.resourceId
}

afterEach(() => {
  for (const target of paths.splice(0)) fs.rmSync(target, { force: true, recursive: true })
})

describe('mobile workspace reads', () => {
  it('pages opaque local tree resources without changing the desktop foreground', async () => {
    const { root, project, reads, foreground, setForeground } = createHarness()
    for (let index = 0; index < 105; index += 1)
      fs.writeFileSync(path.join(root, `file-${String(index).padStart(3, '0')}.txt`), 'safe')
    setForeground('desktop-review')
    const first = mobileWorkspaceTreePageSchema.parse(
      await reads.dispatch(device, { op: 'workspace.tree', projectId: project.projectId })
    )
    expect(first.items).toHaveLength(100)
    expect(first.items.every((item) => !item.displayPath.includes(root))).toBe(true)
    expect(new Set(first.items.map((item) => item.resourceId)).size).toBe(100)
    const cursor = first.nextCursor
    if (!cursor) throw new Error('expected a second page')
    const second = mobileWorkspaceTreePageSchema.parse(
      await reads.dispatch(device, {
        op: 'workspace.tree',
        projectId: project.projectId,
        cursor,
      })
    )
    expect(second.items).toHaveLength(5)
    expect(second.nextCursor).toBeNull()
    expect(foreground()).toBe('desktop-review')
  })

  it('reads UTF-8 files in bounded chunks and rejects stale revisions', async () => {
    const { root, project, reads } = createHarness()
    fs.writeFileSync(path.join(root, 'notes.txt'), 'x'.repeat(40_000), 'utf8')
    const tree = mobileWorkspaceTreePageSchema.parse(
      await reads.dispatch(device, { op: 'workspace.tree', projectId: project.projectId })
    )
    const resourceId = requireResourceId(tree, 'notes.txt')
    const first = mobileWorkspaceFileReadSchema.parse(
      await reads.dispatch(device, {
        op: 'workspace.file.read',
        projectId: project.projectId,
        resourceId,
      })
    )
    expect(Buffer.byteLength(first.content, 'utf8')).toBeLessThanOrEqual(32 * 1024)
    expect(first.nextOffset).not.toBeNull()
    await expect(
      reads.dispatch(device, {
        op: 'workspace.file.read',
        projectId: project.projectId,
        resourceId,
        expectedRevision: '0'.repeat(64),
      })
    ).rejects.toMatchObject({ code: 'stale_file' })
  })

  it('blocks symlink escapes, protected metadata, binary content, and oversized files', async () => {
    const { root, project, resources, reads } = createHarness()
    fs.mkdirSync(path.join(root, '.git'))
    fs.writeFileSync(path.join(root, '.git', 'config'), 'private')
    fs.writeFileSync(path.join(root, '.env'), 'PRIVATE_TOKEN=not-for-mobile')
    fs.writeFileSync(path.join(root, 'binary.bin'), Buffer.from([0, 255]))
    fs.writeFileSync(path.join(root, 'large.txt'), Buffer.alloc(1024 * 1024 + 1, 97))
    const tree = mobileWorkspaceTreePageSchema.parse(
      await reads.dispatch(device, { op: 'workspace.tree', projectId: project.projectId })
    )
    expect(tree.items.some((item) => item.displayPath === '.git')).toBe(false)
    expect(tree.items.some((item) => item.displayPath === '.env')).toBe(false)
    const binaryId = requireResourceId(tree, 'binary.bin')
    const largeId = requireResourceId(tree, 'large.txt')
    await expect(
      reads.dispatch(device, {
        op: 'workspace.file.read',
        projectId: project.projectId,
        resourceId: binaryId,
      })
    ).rejects.toMatchObject({ code: 'binary_file' })
    await expect(
      reads.dispatch(device, {
        op: 'workspace.file.read',
        projectId: project.projectId,
        resourceId: largeId,
      })
    ).rejects.toMatchObject({ code: 'file_too_large' })

    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mobile-outside-'))
    paths.push(outside)
    const link = path.join(root, 'escape')
    try {
      fs.symlinkSync(outside, link, 'junction')
    } catch {
      return
    }
    const escaped = resources.remember({
      projectId: project.projectId,
      origin: 'local',
      targetPath: link,
      displayPath: 'escape',
      kind: 'directory',
    })
    await expect(
      reads.dispatch(device, {
        op: 'workspace.tree',
        projectId: project.projectId,
        directoryId: escaped.resourceId,
      })
    ).rejects.toMatchObject({ code: 'resource_forbidden' })
  })

  it('uses literal bounded search and hides untrusted or remote origins', async () => {
    const { root, project, reads } = createHarness()
    for (let index = 0; index < 26; index += 1)
      fs.writeFileSync(path.join(root, `match-${index}.txt`), 'needle [not-regex] value')
    const result = mobileWorkspaceSearchPageSchema.parse(
      await reads.dispatch(device, {
        op: 'workspace.search',
        projectId: project.projectId,
        query: '[not-regex]',
      })
    )
    expect(result.items).toHaveLength(25)
    expect(result.items[0]?.resource.displayPath).toMatch(/^match-\d+\.txt$/)
    const cursor = result.nextCursor
    if (!cursor) throw new Error('expected search pagination')
    await expect(
      reads.dispatch(device, {
        op: 'workspace.search',
        projectId: project.projectId,
        query: 'different literal',
        cursor,
      })
    ).rejects.toMatchObject({ code: 'search_cancelled' })

    const untrusted = createHarness({ trusted: false })
    expect(untrusted.reads.capabilities(device, untrusted.project)).toEqual([])
    await expect(
      untrusted.reads.dispatch(device, {
        op: 'workspace.tree',
        projectId: untrusted.project.projectId,
      })
    ).rejects.toMatchObject({ code: 'resource_forbidden' })

    const remote = createHarness({
      project: {
        projectId: '33333333-3333-4333-8333-333333333333',
        workspacePath: 'ssh://orphaned/project',
        displayName: 'Remote',
        executionKind: 'ssh_workspace',
        available: false,
      },
    })
    expect(remote.reads.capabilities(device, remote.project)).toEqual([])
    expect(
      mobileRemoteWorkspaceAdapter({ executionKind: 'ssh_workspace', available: true }, null)
    ).toBeNull()
    await expect(
      remote.reads.dispatch(device, { op: 'workspace.tree', projectId: remote.project.projectId })
    ).rejects.toMatchObject({ code: 'origin_unavailable' })
  })
})
