import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import simpleGit from 'simple-git'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LocalGitMutations } from '../electron/mobile/gitMutate'
import { MemoryGitMutationStore } from '../electron/mobile/gitMutationStore'
import { MobileGitReads } from '../electron/mobile/gitReads'
import type { MobileDevice, MobileProjectRef } from '../electron/mobile/store'
import { mobileGitMutationResultSchema, mobileGitStatusPageSchema } from '../src/lib/mobile/v2'

const roots: string[] = []
const device: MobileDevice = {
  deviceId: 'a1111111-1111-4111-8111-111111111111',
  displayName: 'Mutation receipt test phone',
  scopes: ['git:read', 'git:stage'],
  revoked: false,
  lastSeenAt: null,
}

interface Harness {
  root: string
  git: ReturnType<typeof simpleGit>
  project: MobileProjectRef
  reads: MobileGitReads
  mutations: MemoryGitMutationStore
  devices: Map<string, MobileDevice>
}

class FailingUncertainMutationStore extends MemoryGitMutationStore {
  override markUncertain(_mutationId: string): void {
    throw new Error('simulated receipt storage failure')
  }
}

async function createHarness(
  mutations: MemoryGitMutationStore = new MemoryGitMutationStore()
): Promise<Harness> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mobile-git-receipt-'))
  roots.push(root)
  const git = simpleGit({ baseDir: root })
  await git.init()
  await git.addConfig('user.email', 'test@example.com')
  await git.addConfig('user.name', 'Test User')
  fs.writeFileSync(path.join(root, 'tracked.txt'), 'base\n', 'utf8')
  await git.add('tracked.txt')
  await git.commit('initial')
  const project: MobileProjectRef = {
    projectId: 'a2222222-2222-4222-8222-222222222222',
    workspacePath: root,
    displayName: 'Mutation receipt workspace',
    executionKind: 'local',
    available: true,
  }
  const devices = new Map([[device.deviceId, device]])
  const reads = new MobileGitReads({
    getProjects: () => [project],
    getDevice: (deviceId) => devices.get(deviceId) ?? null,
    isWorkspaceTrusted: () => true,
    mutations,
  })
  return { root, git, project, reads, mutations, devices }
}

async function status(reads: MobileGitReads, projectId: string) {
  return mobileGitStatusPageSchema.parse(
    await reads.dispatch(device, { op: 'git.status', projectId, area: 'unstaged' })
  )
}

function changeId(
  page: ReturnType<typeof mobileGitStatusPageSchema.parse>,
  displayPath: string
): string {
  const change = page.items.find((item) => item.displayPath === displayPath)
  if (!change) throw new Error(`Missing change for ${displayPath}`)
  return change.changeId
}

async function stage(
  reads: MobileGitReads,
  projectId: string,
  changeIds: string[],
  expectedStatusRevision: string,
  requestId = randomUUID()
) {
  return mobileGitMutationResultSchema.parse(
    await reads.dispatch(
      device,
      { op: 'git.stage', projectId, changeIds, expectedStatusRevision },
      requestId,
      ['git_stage_v1']
    )
  )
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { force: true, recursive: true })
})

describe('mobile Git mutation receipts', () => {
  it('keeps a possible index outcome unknown when the durable receipt write fails', async () => {
    const { root, project, reads } = await createHarness(new FailingUncertainMutationStore())
    fs.writeFileSync(path.join(root, 'tracked.txt'), 'reviewed\n', 'utf8')
    const page = await status(reads, project.projectId)
    const execute = vi
      .spyOn(LocalGitMutations.prototype, 'execute')
      .mockImplementation(async (_mutation, finalPermit) => {
        expect(finalPermit()).toBe(true)
        throw new Error('simulated post-spawn failure')
      })
    try {
      await expect(
        stage(reads, project.projectId, [changeId(page, 'tracked.txt')], page.statusRevision)
      ).rejects.toMatchObject({ code: 'request_outcome_unknown' })
    } finally {
      execute.mockRestore()
    }
  })

  it('abandons a deterministic pre-index receipt so its request ID can be retried', async () => {
    const { root, git, project, reads } = await createHarness()
    fs.writeFileSync(path.join(root, 'tracked.txt'), 'reviewed\n', 'utf8')
    const page = await status(reads, project.projectId)
    const id = changeId(page, 'tracked.txt')
    const requestId = randomUUID()

    await expect(
      stage(reads, project.projectId, [id], '0'.repeat(64), requestId)
    ).rejects.toMatchObject({ code: 'stale_git' })
    await expect(
      stage(reads, project.projectId, [id], '0'.repeat(64), requestId)
    ).rejects.toMatchObject({ code: 'stale_git' })

    await expect(
      stage(reads, project.projectId, [id], page.statusRevision, requestId)
    ).resolves.toMatchObject({ operation: 'stage', changeIds: [id] })
    expect((await git.diff(['--cached', '--name-only'])).trim()).toBe('tracked.txt')
  }, 15_000)

  it('replays only a matching durable completed request and rejects a changed binding', async () => {
    const { root, project, reads, mutations, devices } = await createHarness()
    fs.writeFileSync(path.join(root, 'tracked.txt'), 'durable\n', 'utf8')
    const page = await status(reads, project.projectId)
    const requestId = randomUUID()
    const result = await stage(
      reads,
      project.projectId,
      [changeId(page, 'tracked.txt')],
      page.statusRevision,
      requestId
    )
    const restarted = new MobileGitReads({
      getProjects: () => [project],
      getDevice: (deviceId) => devices.get(deviceId) ?? null,
      isWorkspaceTrusted: () => true,
      mutations,
    })
    await expect(
      restarted.recoverMutation(
        device,
        {
          op: 'git.stage',
          projectId: project.projectId,
          changeIds: result.changeIds,
          expectedStatusRevision: page.statusRevision,
        },
        requestId,
        ['git_stage_v1']
      )
    ).resolves.toEqual({ kind: 'response', payload: result })
    await expect(
      restarted.recoverMutation(
        device,
        {
          op: 'git.stage',
          projectId: project.projectId,
          changeIds: [randomUUID()],
          expectedStatusRevision: page.statusRevision,
        },
        requestId,
        ['git_stage_v1']
      )
    ).rejects.toMatchObject({ code: 'invalid_request' })
    await expect(
      restarted.dispatch(
        device,
        {
          op: 'git.stage',
          projectId: project.projectId,
          changeIds: [randomUUID()],
          expectedStatusRevision: page.statusRevision,
        },
        requestId,
        ['git_stage_v1']
      )
    ).rejects.toMatchObject({ code: 'invalid_request' })
    expect(
      mobileGitMutationResultSchema.parse(
        await restarted.dispatch(
          device,
          {
            op: 'git.stage',
            projectId: project.projectId,
            changeIds: result.changeIds,
            expectedStatusRevision: page.statusRevision,
          },
          requestId,
          ['git_stage_v1']
        )
      )
    ).toEqual(result)
  })
})
