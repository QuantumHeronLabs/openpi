import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import simpleGit from 'simple-git'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { withGitLock } from '../electron/git/gitLock'
import { LocalGitMutations } from '../electron/mobile/gitMutate'
import { MobileGitReads } from '../electron/mobile/gitReads'
import type { MobileDevice, MobileProjectRef } from '../electron/mobile/store'
import {
  mobileGitMutationResultSchema,
  mobileGitStatusPageSchema,
  mobileV2RequestSchema,
} from '../src/lib/mobile/v2'

const roots: string[] = []
const device: MobileDevice = {
  deviceId: 'a1111111-1111-4111-8111-111111111111',
  displayName: 'Stage test phone',
  scopes: ['git:read', 'git:stage'],
  revoked: false,
  lastSeenAt: null,
}

interface Harness {
  root: string
  git: ReturnType<typeof simpleGit>
  project: MobileProjectRef
  reads: MobileGitReads
  devices: Map<string, MobileDevice>
}

async function createHarness(): Promise<Harness> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mobile-git-mutate-'))
  roots.push(root)
  const git = simpleGit({ baseDir: root })
  await git.init()
  await git.addConfig('user.email', 'test@example.com')
  await git.addConfig('user.name', 'Test User')
  fs.writeFileSync(path.join(root, 'tracked.txt'), 'base\n', 'utf8')
  fs.writeFileSync(path.join(root, 'second.txt'), 'second base\n', 'utf8')
  await git.add(['tracked.txt', 'second.txt'])
  await git.commit('initial')
  const project: MobileProjectRef = {
    projectId: 'a2222222-2222-4222-8222-222222222222',
    workspacePath: root,
    displayName: 'Mutation workspace',
    executionKind: 'local',
    available: true,
  }
  const devices = new Map([[device.deviceId, device]])
  const reads = new MobileGitReads({
    getProjects: () => [project],
    getDevice: (deviceId) => devices.get(deviceId) ?? null,
    isWorkspaceTrusted: () => true,
  })
  return { root, git, project, reads, devices }
}

async function status(reads: MobileGitReads, projectId: string, area: 'staged' | 'unstaged') {
  return mobileGitStatusPageSchema.parse(
    await reads.dispatch(device, { op: 'git.status', projectId, area })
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

async function mutate(
  reads: MobileGitReads,
  op: 'git.stage' | 'git.unstage',
  projectId: string,
  changeIds: string[],
  expectedStatusRevision: string,
  requestId = randomUUID()
) {
  return mobileGitMutationResultSchema.parse(
    await reads.dispatch(device, { op, projectId, changeIds, expectedStatusRevision }, requestId, [
      'git_stage_v1',
    ])
  )
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { force: true, recursive: true })
})

describe('mobile Git exact-ID mutations', () => {
  it('stages only the selected reviewed change and returns a fresh revision', async () => {
    const { root, git, project, reads } = await createHarness()
    fs.writeFileSync(path.join(root, 'tracked.txt'), 'reviewed\n', 'utf8')
    fs.writeFileSync(path.join(root, 'second.txt'), 'unreviewed\n', 'utf8')
    const page = await status(reads, project.projectId, 'unstaged')
    const result = await mutate(
      reads,
      'git.stage',
      project.projectId,
      [changeId(page, 'tracked.txt')],
      page.statusRevision
    )

    expect(result).toMatchObject({ operation: 'stage', changeIds: [expect.any(String)] })
    expect(result.statusRevision).not.toBe(page.statusRevision)
    expect((await git.diff(['--cached', '--name-only'])).trim()).toBe('tracked.txt')
    expect((await git.diff(['--name-only'])).trim()).toBe('second.txt')
  })

  it('rejects a selected index write occurring after preflight and before final review', async () => {
    const { root, git, project, reads } = await createHarness()
    fs.writeFileSync(path.join(root, 'tracked.txt'), 'reviewed\n', 'utf8')
    const page = await status(reads, project.projectId, 'unstaged')
    const originalPrepareStage = LocalGitMutations.prototype.prepareStage
    const prepareStage = vi
      .spyOn(LocalGitMutations.prototype, 'prepareStage')
      .mockImplementation(async function (this: LocalGitMutations, workspace, entries) {
        const mutation = await originalPrepareStage.call(this, workspace, entries)
        // This is the former final-snapshot-to-spawn gap: another Desktop actor
        // changes the selected index entry after captured bytes/blob preparation.
        fs.writeFileSync(path.join(root, 'tracked.txt'), 'concurrent staged\n', 'utf8')
        await git.add('tracked.txt')
        fs.writeFileSync(path.join(root, 'tracked.txt'), 'reviewed\n', 'utf8')
        return mutation
      })
    try {
      await expect(
        mutate(
          reads,
          'git.stage',
          project.projectId,
          [changeId(page, 'tracked.txt')],
          page.statusRevision
        )
      ).rejects.toMatchObject({ code: 'stale_git' })
    } finally {
      prepareStage.mockRestore()
    }

    expect(await git.raw(['show', ':tracked.txt'])).toBe('concurrent staged\n')
    expect(fs.readFileSync(path.join(root, 'tracked.txt'), 'utf8')).toBe('reviewed\n')
  })

  it('unstages only the selected reviewed change and leaves unrelated staged work intact', async () => {
    const { root, git, project, reads } = await createHarness()
    fs.writeFileSync(path.join(root, 'tracked.txt'), 'first staged\n', 'utf8')
    fs.writeFileSync(path.join(root, 'second.txt'), 'second staged\n', 'utf8')
    await git.add(['tracked.txt', 'second.txt'])
    const page = await status(reads, project.projectId, 'staged')
    await mutate(
      reads,
      'git.unstage',
      project.projectId,
      [changeId(page, 'tracked.txt')],
      page.statusRevision
    )

    expect((await git.diff(['--cached', '--name-only'])).trim()).toBe('second.txt')
    expect((await git.diff(['--name-only'])).trim()).toBe('tracked.txt')
  })

  it('rejects stale, unknown, and unnegotiated mutation intents before index writes', async () => {
    const { root, git, project, reads } = await createHarness()
    fs.writeFileSync(path.join(root, 'tracked.txt'), 'reviewed once\n', 'utf8')
    const page = await status(reads, project.projectId, 'unstaged')
    fs.writeFileSync(path.join(root, 'tracked.txt'), 'changed after review\n', 'utf8')
    await expect(
      mutate(
        reads,
        'git.stage',
        project.projectId,
        [changeId(page, 'tracked.txt')],
        page.statusRevision
      )
    ).rejects.toMatchObject({ code: 'stale_git' })
    const current = await status(reads, project.projectId, 'unstaged')
    await expect(
      reads.dispatch(
        device,
        {
          op: 'git.stage',
          projectId: project.projectId,
          changeIds: [randomUUID()],
          expectedStatusRevision: current.statusRevision,
        },
        randomUUID(),
        ['git_stage_v1']
      )
    ).rejects.toMatchObject({ code: 'resource_unavailable' })
    await expect(
      reads.dispatch(
        device,
        {
          op: 'git.stage',
          projectId: project.projectId,
          changeIds: [changeId(current, 'tracked.txt')],
          expectedStatusRevision: current.statusRevision,
        },
        randomUUID()
      )
    ).rejects.toMatchObject({ code: 'scope_denied' })
    expect((await git.diff(['--cached', '--name-only'])).trim()).toBe('')
  })

  it('rechecks a queued stage after scope removal and cannot force-add ignored files', async () => {
    const { root, git, project, reads, devices } = await createHarness()
    fs.writeFileSync(path.join(root, '.gitignore'), 'ignored.txt\n', 'utf8')
    fs.writeFileSync(path.join(root, 'ignored.txt'), 'never force add\n', 'utf8')
    fs.writeFileSync(path.join(root, 'tracked.txt'), 'queued\n', 'utf8')
    const page = await status(reads, project.projectId, 'unstaged')
    expect(page.items.map((item) => item.displayPath)).not.toContain('ignored.txt')
    const blocker = new Promise<void>((resolve) => {
      void withGitLock(root, async () => {
        await new Promise<void>((release) => {
          setTimeout(() => {
            devices.set(device.deviceId, { ...device, scopes: ['git:read'] })
            release()
            resolve()
          }, 10)
        })
      })
    })
    const pending = mutate(
      reads,
      'git.stage',
      project.projectId,
      [changeId(page, 'tracked.txt')],
      page.statusRevision
    )
    await blocker
    await expect(pending).rejects.toMatchObject({ code: 'scope_denied' })
    expect((await git.diff(['--cached', '--name-only'])).trim()).toBe('')
  })

  it('accepts strict opaque stage and unstage requests only', () => {
    const base = { protocolVersion: 2 as const, kind: 'request' as const, requestId: randomUUID() }
    expect(
      mobileV2RequestSchema.safeParse({
        ...base,
        payload: {
          op: 'git.stage',
          projectId: 'a2222222-2222-4222-8222-222222222222',
          changeIds: ['a3333333-3333-4333-8333-333333333333'],
          expectedStatusRevision: 'a'.repeat(64),
        },
      }).success
    ).toBe(true)
    expect(
      mobileV2RequestSchema.safeParse({
        ...base,
        payload: {
          op: 'git.unstage',
          projectId: 'a2222222-2222-4222-8222-222222222222',
          changeIds: ['a3333333-3333-4333-8333-333333333333'],
          expectedStatusRevision: 'a'.repeat(64),
          path: 'C:\\private',
        },
      }).success
    ).toBe(false)
  })
})
