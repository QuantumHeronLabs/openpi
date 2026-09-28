import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import simpleGit from 'simple-git'
import { afterEach, describe, expect, it } from 'vitest'
import { MemoryGitMutationStore } from '../electron/mobile/gitMutationStore'
import { MobileGitReads } from '../electron/mobile/gitReads'
import type { MobileDevice, MobileProjectRef } from '../electron/mobile/store'
import { mobileGitStatusPageSchema } from '../src/lib/mobile/v2'

const roots: string[] = []
const owner: MobileDevice = {
  deviceId: 'b1111111-1111-4111-8111-111111111111',
  displayName: 'Owner phone',
  scopes: ['git:read', 'git:stage'],
  revoked: false,
  lastSeenAt: null,
}
const foreign: MobileDevice = {
  ...owner,
  deviceId: 'b3333333-3333-4333-8333-333333333333',
  displayName: 'Foreign phone',
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { force: true, recursive: true })
})

async function createHarness() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mobile-git-mutation-security-'))
  roots.push(root)
  const git = simpleGit({ baseDir: root })
  await git.init()
  await git.addConfig('user.email', 'test@example.com')
  await git.addConfig('user.name', 'Test User')
  fs.mkdirSync(path.join(root, 'nested'))
  fs.writeFileSync(path.join(root, 'nested', 'review.txt'), 'base\n', 'utf8')
  await git.add('nested/review.txt')
  await git.commit('initial')
  const project: MobileProjectRef = {
    projectId: 'b2222222-2222-4222-8222-222222222222',
    workspacePath: root,
    displayName: 'Mutation security workspace',
    executionKind: 'local',
    available: true,
  }
  const devices = new Map([
    [owner.deviceId, owner],
    [foreign.deviceId, foreign],
  ])
  let deviceLookupHook: ((deviceId: string) => void) | null = null
  const mutations = new MemoryGitMutationStore()
  const reads = new MobileGitReads({
    getProjects: () => [project],
    getDevice: (deviceId) => {
      deviceLookupHook?.(deviceId)
      return devices.get(deviceId) ?? null
    },
    isWorkspaceTrusted: () => true,
    mutations,
  })
  return {
    root,
    git,
    project,
    reads,
    mutations,
    setDeviceLookupHook: (hook: ((deviceId: string) => void) | null) => {
      deviceLookupHook = hook
    },
  }
}

describe('mobile Git mutation containment and fencing', () => {
  it('does not stage a reviewed handle owned by another paired device', async () => {
    const { root, git, project, reads } = await createHarness()
    fs.writeFileSync(path.join(root, 'nested', 'review.txt'), 'changed\n', 'utf8')
    const page = mobileGitStatusPageSchema.parse(
      await reads.dispatch(owner, {
        op: 'git.status',
        projectId: project.projectId,
        area: 'unstaged',
      })
    )
    const change = page.items[0]
    if (!change) throw new Error('missing reviewed change')
    await expect(
      reads.dispatch(
        foreign,
        {
          op: 'git.stage',
          projectId: project.projectId,
          changeIds: [change.changeId],
          expectedStatusRevision: page.statusRevision,
        },
        'b4444444-4444-4444-8444-444444444444',
        ['git_stage_v1']
      )
    ).rejects.toMatchObject({ code: 'resource_forbidden' })
    expect((await git.diff(['--cached', '--name-only'])).trim()).toBe('')
  })

  it('fences a clear that races immediately before the index spawn', async () => {
    const { root, git, project, reads, setDeviceLookupHook } = await createHarness()
    fs.writeFileSync(path.join(root, 'nested', 'review.txt'), 'reviewed\n', 'utf8')
    const page = mobileGitStatusPageSchema.parse(
      await reads.dispatch(owner, {
        op: 'git.status',
        projectId: project.projectId,
        area: 'unstaged',
      })
    )
    const change = page.items[0]
    if (!change) throw new Error('missing reviewed change')

    let lookups = 0
    setDeviceLookupHook((deviceId) => {
      lookups += 1
      // The fifth lookup is the synchronous final permit: capture, initial
      // prepare, two lock rechecks, then the check directly before spawn.
      if (lookups === 5) reads.clearDevice(deviceId)
    })
    await expect(
      reads.dispatch(
        owner,
        {
          op: 'git.stage',
          projectId: project.projectId,
          changeIds: [change.changeId],
          expectedStatusRevision: page.statusRevision,
        },
        'b6666666-6666-4666-8666-666666666666',
        ['git_stage_v1']
      )
    ).rejects.toMatchObject({ code: 'scope_denied' })

    expect(lookups).toBe(5)
    expect((await git.diff(['--cached', '--name-only'])).trim()).toBe('')
  })

  it('revalidates a post-review symlink or junction swap before staging', async () => {
    const { root, git, project, reads } = await createHarness()
    const nested = path.join(root, 'nested')
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mobile-git-mutation-outside-'))
    roots.push(outside)
    fs.writeFileSync(path.join(nested, 'review.txt'), 'reviewed\n', 'utf8')
    const page = mobileGitStatusPageSchema.parse(
      await reads.dispatch(owner, {
        op: 'git.status',
        projectId: project.projectId,
        area: 'unstaged',
      })
    )
    const change = page.items[0]
    if (!change) throw new Error('missing reviewed change')
    fs.writeFileSync(path.join(outside, 'review.txt'), 'outside\n', 'utf8')
    fs.rmSync(nested, { force: true, recursive: true })
    try {
      fs.symlinkSync(outside, nested, process.platform === 'win32' ? 'junction' : 'dir')
    } catch {
      return
    }
    await expect(
      reads.dispatch(
        owner,
        {
          op: 'git.stage',
          projectId: project.projectId,
          changeIds: [change.changeId],
          expectedStatusRevision: page.statusRevision,
        },
        'b5555555-5555-4555-8555-555555555555',
        ['git_stage_v1']
      )
    ).rejects.toMatchObject({ code: expect.stringMatching(/stale_git|resource_/u) })
    expect((await git.diff(['--cached', '--name-only'])).trim()).toBe('')
  })
})
