import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import simpleGit from 'simple-git'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { withGitLock } from '../electron/git/gitLock'
import { MobileGitReads } from '../electron/mobile/gitReads'
import { LocalGit } from '../electron/mobile/localGit'
import type { MobileDevice, MobileProjectRef } from '../electron/mobile/store'
import {
  MOBILE_GIT_STATUS_PAGE_SIZE,
  mobileGitDiffSchema,
  mobileGitStatusPageSchema,
} from '../src/lib/mobile/v2'

const temporaryRoots: string[] = []

const owner: MobileDevice = {
  deviceId: '91111111-1111-4111-8111-111111111111',
  displayName: 'Owner phone',
  scopes: ['git:read'],
  revoked: false,
  lastSeenAt: null,
}
const foreign: MobileDevice = {
  ...owner,
  deviceId: '93333333-3333-4333-8333-333333333333',
  displayName: 'Foreign phone',
}

interface Harness {
  root: string
  git: ReturnType<typeof simpleGit>
  project: MobileProjectRef
  reads: MobileGitReads
  devices: Map<string, MobileDevice>
}

interface Deferred {
  promise: Promise<void>
  resolve: () => void
}

function deferred(): Deferred {
  let resolvePromise: ((value: void | PromiseLike<void>) => void) | undefined
  const promise = new Promise<void>((resolve) => {
    resolvePromise = resolve
  })
  return {
    promise,
    resolve: () => {
      if (!resolvePromise) throw new Error('Deferred promise is not initialized')
      resolvePromise()
    },
  }
}

async function createHarness(
  getDevice?: (deviceId: string) => MobileDevice | null
): Promise<Harness> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mobile-git-security-'))
  temporaryRoots.push(root)
  const git = simpleGit({ baseDir: root })
  await git.init()
  await git.addConfig('user.email', 'test@example.com')
  await git.addConfig('user.name', 'Test User')
  fs.writeFileSync(path.join(root, 'tracked.txt'), 'base\n', 'utf8')
  await git.add('tracked.txt')
  await git.commit('initial')
  const project: MobileProjectRef = {
    projectId: '92222222-2222-4222-8222-222222222222',
    workspacePath: root,
    displayName: 'Security test workspace',
    executionKind: 'local',
    available: true,
  }
  const devices = new Map([
    [owner.deviceId, owner],
    [foreign.deviceId, foreign],
  ])
  const reads = new MobileGitReads({
    getProjects: () => [project],
    getDevice: getDevice ?? ((deviceId) => devices.get(deviceId) ?? null),
    isWorkspaceTrusted: () => true,
  })
  return { root, git, project, reads, devices }
}

function statusRequest(
  projectId: string,
  area: 'staged' | 'unstaged',
  expectedStatusRevision?: string,
  cursor?: string
) {
  return {
    op: 'git.status' as const,
    projectId,
    area,
    ...(expectedStatusRevision ? { expectedStatusRevision } : {}),
    ...(cursor ? { cursor } : {}),
  }
}

async function status(
  reads: MobileGitReads,
  device: MobileDevice,
  projectId: string,
  area: 'staged' | 'unstaged'
) {
  return mobileGitStatusPageSchema.parse(
    await reads.dispatch(device, statusRequest(projectId, area))
  )
}

function requiredChange(
  page: ReturnType<typeof mobileGitStatusPageSchema.parse>,
  displayPath: string
) {
  const change = page.items.find((item) => item.displayPath === displayPath)
  if (!change) throw new Error(`Missing Git change for ${displayPath}`)
  return change
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) fs.rmSync(root, { force: true, recursive: true })
})

describe('mobile Git read security regressions', () => {
  it('does not expose an absolute Git diff prefix from repository configuration', async () => {
    const { root, git, project, reads } = await createHarness()
    const prefix = `${root.replaceAll('\\', '/')}/outside/`
    await git.addConfig('diff.srcPrefix', prefix)
    await git.addConfig('diff.dstPrefix', prefix)
    fs.writeFileSync(path.join(root, 'tracked.txt'), 'changed\n', 'utf8')
    const page = await status(reads, owner, project.projectId, 'unstaged')
    const change = requiredChange(page, 'tracked.txt')

    const result = await reads
      .dispatch(owner, {
        op: 'git.diff',
        projectId: project.projectId,
        changeId: change.changeId,
        expectedStatusRevision: page.statusRevision,
      })
      .then(
        (value) => ({ error: null, value }),
        (error: unknown) => ({ error, value: null })
      )
    if (result.error) {
      expect(result.error).toMatchObject({ code: 'resource_forbidden' })
    } else {
      const diff = mobileGitDiffSchema.parse(result.value)
      expect(diff.diff).not.toContain(prefix)
      expect(diff.diff).not.toContain(root.replaceAll('\\', '/'))
    }
  })

  it('stales a staged diff after HEAD moves beyond its reviewed status', async () => {
    const { root, git, project, reads } = await createHarness()
    fs.writeFileSync(path.join(root, 'tracked.txt'), 'staged\n', 'utf8')
    await git.add('tracked.txt')
    const page = await status(reads, owner, project.projectId, 'staged')
    const change = requiredChange(page, 'tracked.txt')
    await git.commit('move HEAD')

    await expect(
      reads.dispatch(owner, {
        op: 'git.diff',
        projectId: project.projectId,
        changeId: change.changeId,
        expectedStatusRevision: page.statusRevision,
      })
    ).rejects.toMatchObject({ code: 'stale_git' })
  })

  it('does not let a foreign device consume the owner cursor', async () => {
    const { root, project, reads } = await createHarness()
    const indexState = vi.spyOn(LocalGit.prototype, 'indexState').mockResolvedValue('')
    try {
      for (let index = 0; index <= MOBILE_GIT_STATUS_PAGE_SIZE; index += 1)
        fs.writeFileSync(
          path.join(root, `untracked-${index.toString().padStart(3, '0')}.txt`),
          'safe\n'
        )
      const first = await status(reads, owner, project.projectId, 'unstaged')
      const cursor = first.nextCursor
      if (!cursor) throw new Error('Expected a second Git status page')

      await expect(
        reads.dispatch(
          foreign,
          statusRequest(project.projectId, 'unstaged', first.statusRevision, cursor)
        )
      ).rejects.toMatchObject({ code: 'resource_forbidden' })
      const second = mobileGitStatusPageSchema.parse(
        await reads.dispatch(
          owner,
          statusRequest(project.projectId, 'unstaged', first.statusRevision, cursor)
        )
      )
      expect(second.items).toHaveLength(1)
    } finally {
      indexState.mockRestore()
    }
  }, 30_000)

  it('rechecks a queued diff after device revocation or scope downgrade', async () => {
    for (const nextDevice of [
      { ...owner, revoked: true },
      { ...owner, scopes: [] as MobileDevice['scopes'] },
    ]) {
      const devices = new Map<string, MobileDevice>([
        [owner.deviceId, owner],
        [foreign.deviceId, foreign],
      ])
      const reachedPrepare = deferred()
      let queueProbe = false
      const harness = await createHarness((deviceId) => {
        const current = devices.get(deviceId) ?? null
        if (queueProbe && deviceId === owner.deviceId) reachedPrepare.resolve()
        return current
      })
      fs.writeFileSync(path.join(harness.root, 'tracked.txt'), 'queued\n', 'utf8')
      const page = await status(harness.reads, owner, harness.project.projectId, 'unstaged')
      const change = requiredChange(page, 'tracked.txt')
      const locked = deferred()
      const enteredLock = deferred()
      const blocker = withGitLock(harness.root, async () => {
        enteredLock.resolve()
        await locked.promise
      })
      await enteredLock.promise
      queueProbe = true
      const pending = harness.reads.dispatch(owner, {
        op: 'git.diff',
        projectId: harness.project.projectId,
        changeId: change.changeId,
        expectedStatusRevision: page.statusRevision,
      })
      await reachedPrepare.promise
      devices.set(owner.deviceId, nextDevice)
      locked.resolve()
      await blocker
      await expect(pending).rejects.toMatchObject({ code: 'scope_denied' })
    }
  })

  it('hides a linked worktree whose Git metadata resolves outside the workspace', async () => {
    const { git, project } = await createHarness()
    const linked = path.join(os.tmpdir(), `openpi-mobile-git-linked-${Date.now()}-${Math.random()}`)
    await git.raw(['worktree', 'add', '--detach', linked, 'HEAD'])
    try {
      const linkedProject = { ...project, workspacePath: linked }
      const linkedReads = new MobileGitReads({
        getProjects: () => [linkedProject],
        getDevice: (deviceId) => (deviceId === owner.deviceId ? owner : null),
        isWorkspaceTrusted: () => true,
      })
      expect(await linkedReads.capabilities(owner, [linkedProject])).toEqual(new Map())
    } finally {
      await git.raw(['worktree', 'remove', '--force', linked]).catch(() => undefined)
      fs.rmSync(linked, { force: true, recursive: true })
    }
  })

  it('does not project a tracked file through a symlinked or junction parent directory', async () => {
    const { root, git, project, reads } = await createHarness()
    const directory = path.join(root, 'nested')
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mobile-git-outside-'))
    temporaryRoots.push(outside)
    fs.mkdirSync(directory)
    fs.writeFileSync(path.join(directory, 'review.txt'), 'initial\n', 'utf8')
    await git.add('nested/review.txt')
    await git.commit('track nested file')
    fs.writeFileSync(path.join(outside, 'review.txt'), 'outside but safe\n', 'utf8')
    fs.rmSync(directory, { force: true, recursive: true })
    try {
      fs.symlinkSync(outside, directory, process.platform === 'win32' ? 'junction' : 'dir')
    } catch {
      return
    }

    const page = await status(reads, owner, project.projectId, 'unstaged')
    expect(page.items.map((item) => item.displayPath)).not.toContain('nested/review.txt')
  })
})
