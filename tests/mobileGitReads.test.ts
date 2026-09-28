import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import simpleGit from 'simple-git'
import { afterEach, describe, expect, it } from 'vitest'
import { MobileGitReads } from '../electron/mobile/gitReads'
import type { MobileDevice, MobileProjectRef } from '../electron/mobile/store'
import { projectGitV2Response } from '../electron/mobile/v2GitResponse'
import {
  mobileGitDiffSchema,
  mobileGitStatusPageSchema,
  mobileV2RequestSchema,
} from '../src/lib/mobile/v2'

const paths: string[] = []

const device: MobileDevice = {
  deviceId: '11111111-1111-4111-8111-111111111111',
  displayName: 'Git test phone',
  scopes: ['git:read'],
  revoked: false,
  lastSeenAt: null,
}

const otherDevice: MobileDevice = {
  ...device,
  deviceId: '33333333-3333-4333-8333-333333333333',
  displayName: 'Other phone',
}

interface GitHarnessOptions {
  executionKind?: MobileProjectRef['executionKind']
  trusted?: boolean
}

async function createHarness(options: GitHarnessOptions = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mobile-git-'))
  paths.push(root)
  const git = simpleGit({ baseDir: root })
  await git.init()
  await git.addConfig('user.email', 'test@example.com')
  await git.addConfig('user.name', 'Test User')
  fs.writeFileSync(path.join(root, 'tracked.txt'), 'base\n', 'utf8')
  await git.add('tracked.txt')
  await git.commit('initial')
  const project: MobileProjectRef = {
    projectId: '22222222-2222-4222-8222-222222222222',
    workspacePath: root,
    displayName: 'Git workspace',
    executionKind: options.executionKind ?? 'local',
    available: true,
  }
  const trustedPaths: string[] = []
  const devices = new Map([
    [device.deviceId, device],
    [otherDevice.deviceId, otherDevice],
  ])
  const reads = new MobileGitReads({
    getProjects: () => [project],
    getDevice: (deviceId) => devices.get(deviceId) ?? null,
    isWorkspaceTrusted: (workspacePath) => {
      trustedPaths.push(workspacePath)
      return options.trusted ?? true
    },
  })
  return { root, git, project, reads, trustedPaths }
}

function statusPayload(
  projectId: string,
  area: 'staged' | 'unstaged',
  expectedStatusRevision?: string
) {
  return {
    op: 'git.status' as const,
    projectId,
    area,
    ...(expectedStatusRevision ? { expectedStatusRevision } : {}),
  }
}

afterEach(() => {
  for (const target of paths.splice(0)) fs.rmSync(target, { force: true, recursive: true })
})

describe('mobile Git review reads', () => {
  it('projects trusted local staged and unstaged states for the same reviewed path', async () => {
    const { root, git, project, reads, trustedPaths } = await createHarness()
    expect(await reads.capabilities(device, [project])).toEqual(
      new Map([[project.projectId, ['status', 'diff']]])
    )
    const tracked = path.join(root, 'tracked.txt')
    fs.writeFileSync(tracked, 'staged change\n', 'utf8')
    await git.add('tracked.txt')
    fs.writeFileSync(tracked, 'unstaged change\n', 'utf8')

    const staged = mobileGitStatusPageSchema.parse(
      await reads.dispatch(device, statusPayload(project.projectId, 'staged'))
    )
    const unstaged = mobileGitStatusPageSchema.parse(
      await reads.dispatch(device, statusPayload(project.projectId, 'unstaged'))
    )

    expect(staged.items).toEqual(
      expect.arrayContaining([expect.objectContaining({ displayPath: 'tracked.txt', status: 'M' })])
    )
    expect(unstaged.items).toEqual(
      expect.arrayContaining([expect.objectContaining({ displayPath: 'tracked.txt', status: 'M' })])
    )
    expect(JSON.stringify({ staged, unstaged })).not.toContain(root)
    expect(trustedPaths).toContain(fs.realpathSync(root))
  })

  it('binds opaque changes to the paired device and produces a safe untracked diff', async () => {
    const { root, project, reads } = await createHarness()
    fs.writeFileSync(path.join(root, 'new-file.txt'), 'new mobile-safe text\n', 'utf8')
    const status = mobileGitStatusPageSchema.parse(
      await reads.dispatch(device, statusPayload(project.projectId, 'unstaged'))
    )
    const change = status.items.find(
      (item) => item.displayPath === 'new-file.txt' && item.status === '?'
    )
    if (!change) throw new Error('missing untracked mobile Git change')

    const diff = mobileGitDiffSchema.parse(
      await reads.dispatch(device, {
        op: 'git.diff',
        projectId: project.projectId,
        changeId: change.changeId,
        expectedStatusRevision: status.statusRevision,
      })
    )
    expect(diff.diff).toContain('+new mobile-safe text')
    expect(JSON.stringify(diff)).not.toContain(root)
    await expect(
      reads.dispatch(otherDevice, {
        op: 'git.diff',
        projectId: project.projectId,
        changeId: change.changeId,
        expectedStatusRevision: status.statusRevision,
      })
    ).rejects.toMatchObject({ code: 'resource_forbidden' })
  })

  it('changes the status revision when modified bytes change without a porcelain change', async () => {
    const { root, project, reads } = await createHarness()
    const tracked = path.join(root, 'tracked.txt')
    fs.writeFileSync(tracked, 'first modified bytes\n', 'utf8')
    const first = mobileGitStatusPageSchema.parse(
      await reads.dispatch(device, statusPayload(project.projectId, 'unstaged'))
    )
    fs.writeFileSync(tracked, 'second modified bytes\n', 'utf8')
    const second = mobileGitStatusPageSchema.parse(
      await reads.dispatch(device, statusPayload(project.projectId, 'unstaged'))
    )

    expect(first.items).toEqual(
      expect.arrayContaining([expect.objectContaining({ displayPath: 'tracked.txt', status: 'M' })])
    )
    expect(second.statusRevision).not.toBe(first.statusRevision)
    await expect(
      reads.dispatch(device, statusPayload(project.projectId, 'unstaged', first.statusRevision))
    ).rejects.toMatchObject({ code: 'stale_git' })
  })

  it('hides protected, secret-bearing, and binary paths before they receive Git handles', async () => {
    const { root, project, reads } = await createHarness()
    fs.mkdirSync(path.join(root, 'secrets'))
    fs.writeFileSync(path.join(root, '.env'), 'ACCESS_TOKEN=private-never-mobile', 'utf8')
    fs.writeFileSync(path.join(root, 'secrets', 'notes.txt'), 'private-never-mobile', 'utf8')
    fs.writeFileSync(path.join(root, 'ordinary.txt'), 'api_key=private-never-mobile', 'utf8')
    fs.writeFileSync(path.join(root, 'binary.bin'), Buffer.from([0, 255]))
    fs.writeFileSync(path.join(root, 'visible.txt'), 'safe review text\n', 'utf8')

    const status = mobileGitStatusPageSchema.parse(
      await reads.dispatch(device, statusPayload(project.projectId, 'unstaged'))
    )
    expect(status.items.map((item) => item.displayPath)).toEqual(['visible.txt'])
    expect(JSON.stringify(status)).not.toContain('private-never-mobile')
    expect(JSON.stringify(status)).not.toContain(root)
  })

  it('fails closed instead of falling back to local Git for SSH and nested project roots', async () => {
    const ssh = await createHarness({ executionKind: 'ssh_workspace' })
    expect(await ssh.reads.capabilities(device, [ssh.project])).toEqual(new Map())
    await expect(
      ssh.reads.dispatch(device, statusPayload(ssh.project.projectId, 'unstaged'))
    ).rejects.toMatchObject({ code: 'origin_unavailable' })
    expect(ssh.trustedPaths).toEqual([])

    const { root, project } = await createHarness()
    const nested = path.join(root, 'nested')
    fs.mkdirSync(nested)
    const nestedProject: MobileProjectRef = {
      ...project,
      projectId: '44444444-4444-4444-8444-444444444444',
      workspacePath: nested,
    }
    const nestedReads = new MobileGitReads({
      getProjects: () => [nestedProject],
      getDevice: (deviceId) => (deviceId === device.deviceId ? device : null),
      isWorkspaceTrusted: () => true,
    })
    await expect(
      nestedReads.dispatch(device, statusPayload(nestedProject.projectId, 'unstaged'))
    ).rejects.toMatchObject({ code: 'origin_unavailable' })
  })
})

describe('mobile Git protocol schemas and projection', () => {
  const projectId = '55555555-5555-4555-8555-555555555555'
  const changeId = '66666666-6666-4666-8666-666666666666'
  const revision = 'a'.repeat(64)

  it('accepts only strict opaque status and diff requests', () => {
    const base = { protocolVersion: 2 as const, kind: 'request' as const, requestId: randomUUID() }
    expect(
      mobileV2RequestSchema.safeParse({
        ...base,
        payload: { op: 'git.status', projectId, area: 'unstaged' },
      }).success
    ).toBe(true)
    expect(
      mobileV2RequestSchema.safeParse({
        ...base,
        payload: { op: 'git.status', projectId, area: 'unstaged', absolutePath: 'C:\\private' },
      }).success
    ).toBe(false)
    expect(
      mobileV2RequestSchema.safeParse({
        ...base,
        payload: { op: 'git.diff', projectId, changeId, expectedStatusRevision: revision },
      }).success
    ).toBe(true)
    expect(
      mobileV2RequestSchema.safeParse({
        ...base,
        payload: { op: 'git.diff', projectId, changeId },
      }).success
    ).toBe(false)
  })

  it('rejects extra response fields and keeps Git response projection path-free', () => {
    const status = {
      branch: 'main',
      isDetached: false,
      area: 'unstaged' as const,
      statusRevision: revision,
      items: [
        {
          changeId,
          displayPath: 'src/App.kt',
          status: 'M' as const,
          area: 'unstaged' as const,
          addedLines: 0,
          removedLines: 0,
          diffAvailable: true,
        },
      ],
      nextCursor: null,
      truncated: false,
    }
    expect(
      mobileGitStatusPageSchema.safeParse({ ...status, absolutePath: 'C:\\private' }).success
    ).toBe(false)
    expect(
      mobileGitDiffSchema.safeParse({
        changeId,
        displayPath: 'src/App.kt',
        area: 'unstaged',
        statusRevision: revision,
        diff: '+safe',
        truncated: false,
        diffHash: 'b'.repeat(64),
        command: 'git diff private',
      }).success
    ).toBe(false)

    const projected = projectGitV2Response('git.status', {
      ...status,
      absolutePath: 'C:\\private',
      command: 'git diff private',
    })
    expect(mobileGitStatusPageSchema.safeParse(projected).success).toBe(true)
    expect(JSON.stringify(projected)).not.toContain('private')
  })
})
