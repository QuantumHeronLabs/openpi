import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import simpleGit from 'simple-git'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { withGitLock } from '../electron/git/gitLock'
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

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { force: true, recursive: true })
})

async function createHarness() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mobile-git-mutation-recovery-'))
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
    displayName: 'Mutation recovery workspace',
    executionKind: 'local',
    available: true,
  }
  const mutations = new MemoryGitMutationStore()
  const reads = new MobileGitReads({
    getProjects: () => [project],
    getDevice: (deviceId) => (deviceId === owner.deviceId ? owner : null),
    isWorkspaceTrusted: () => true,
    mutations,
  })
  return { root, git, project, reads, mutations }
}

describe('mobile Git mutation recovery', () => {
  it('reports a matching pending receipt from an earlier Desktop process as outcome unknown', async () => {
    const { root, git, project, reads } = await createHarness()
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
    const requestId = 'b5555555-5555-4555-8555-555555555555'
    const registry = new MemoryGitMutationStore()
    registry.begin({
      deviceId: owner.deviceId,
      requestId,
      operation: 'stage',
      projectId: project.projectId,
      expectedStatusRevision: page.statusRevision,
      changeIds: [change.changeId],
    })
    const pendingReads = new MobileGitReads({
      getProjects: () => [project],
      getDevice: (deviceId) => (deviceId === owner.deviceId ? owner : null),
      isWorkspaceTrusted: () => true,
      mutations: registry,
    })
    await expect(
      pendingReads.recoverMutation(
        owner,
        {
          op: 'git.stage',
          projectId: project.projectId,
          changeIds: [change.changeId],
          expectedStatusRevision: page.statusRevision,
        },
        requestId,
        ['git_stage_v1']
      )
    ).resolves.toEqual({ kind: 'unknown' })
    await expect(
      pendingReads.dispatch(
        owner,
        {
          op: 'git.stage',
          projectId: project.projectId,
          changeIds: [change.changeId],
          expectedStatusRevision: page.statusRevision,
        },
        requestId,
        ['git_stage_v1']
      )
    ).rejects.toMatchObject({ code: 'request_outcome_unknown' })
    expect((await git.diff(['--cached', '--name-only'])).trim()).toBe('')
  })

  it('reports only an active matching receipt as in progress and rejects a changed binding', async () => {
    const { root, project, reads, mutations } = await createHarness()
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
    const requestId = 'b7777777-7777-4777-8777-777777777777'
    const originalBegin = mutations.begin.bind(mutations)
    let notifyBegan = (): void => undefined
    const begun = new Promise<void>((resolve) => {
      notifyBegan = resolve
    })
    const begin = vi.spyOn(mutations, 'begin').mockImplementation((binding) => {
      const receipt = originalBegin(binding)
      notifyBegan()
      return receipt
    })
    let releaseLock = (): void => undefined
    let notifyLocked = (): void => undefined
    const lockAcquired = new Promise<void>((resolve) => {
      notifyLocked = resolve
    })
    const blocker = withGitLock(root, async () => {
      notifyLocked()
      await new Promise<void>((resolve) => {
        releaseLock = resolve
      })
    })
    try {
      await lockAcquired
      await expect(
        reads.recoverMutation(
          owner,
          {
            op: 'git.stage',
            projectId: project.projectId,
            changeIds: [change.changeId],
            expectedStatusRevision: page.statusRevision,
          },
          requestId,
          ['git_stage_v1']
        )
      ).resolves.toEqual({ kind: 'none' })
      const pending = reads.dispatch(
        owner,
        {
          op: 'git.stage',
          projectId: project.projectId,
          changeIds: [change.changeId],
          expectedStatusRevision: page.statusRevision,
        },
        requestId,
        ['git_stage_v1']
      )
      await begun
      await expect(
        reads.recoverMutation(
          owner,
          {
            op: 'git.stage',
            projectId: project.projectId,
            changeIds: [change.changeId],
            expectedStatusRevision: page.statusRevision,
          },
          requestId,
          ['git_stage_v1']
        )
      ).resolves.toEqual({ kind: 'in_progress' })
      await expect(
        reads.dispatch(
          owner,
          {
            op: 'git.stage',
            projectId: project.projectId,
            changeIds: [change.changeId],
            expectedStatusRevision: page.statusRevision,
          },
          requestId,
          ['git_stage_v1']
        )
      ).rejects.toMatchObject({ code: 'request_in_progress' })
      await expect(
        reads.dispatch(
          owner,
          {
            op: 'git.stage',
            projectId: project.projectId,
            changeIds: [change.changeId],
            expectedStatusRevision: '0'.repeat(64),
          },
          requestId,
          ['git_stage_v1']
        )
      ).rejects.toMatchObject({ code: 'invalid_request' })
      releaseLock()
      await expect(pending).resolves.toMatchObject({ operation: 'stage' })
      await blocker
    } finally {
      releaseLock()
      await blocker
      begin.mockRestore()
    }
  })
})
