import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import simpleGit from 'simple-git'
import { afterEach, describe, expect, it } from 'vitest'
import { MobileGitReads } from '../electron/mobile/gitReads'
import {
  MOBILE_GIT_MAX_CHANGE_BINDINGS,
  MOBILE_GIT_MAX_CURSOR_BINDINGS,
  MobileGitStore,
} from '../electron/mobile/gitStore'
import type { MobileDevice, MobileProjectRef } from '../electron/mobile/store'
import {
  MOBILE_GIT_MAX_DIFF_BYTES,
  mobileGitDiffSchema,
  mobileGitStatusPageSchema,
} from '../src/lib/mobile/v2'

const roots: string[] = []
const device: MobileDevice = {
  deviceId: 'a1111111-1111-4111-8111-111111111111',
  displayName: 'Bounds phone',
  scopes: ['git:read'],
  revoked: false,
  lastSeenAt: null,
}

interface Harness {
  root: string
  git: ReturnType<typeof simpleGit>
  project: MobileProjectRef
  reads: MobileGitReads
}

async function createHarness(): Promise<Harness> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mobile-git-bounds-'))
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
    displayName: 'Bounds workspace',
    executionKind: 'local',
    available: true,
  }
  const reads = new MobileGitReads({
    getProjects: () => [project],
    getDevice: (deviceId) => (deviceId === device.deviceId ? device : null),
    isWorkspaceTrusted: () => true,
  })
  return { root, git, project, reads }
}

async function status(reads: MobileGitReads, projectId: string) {
  return mobileGitStatusPageSchema.parse(
    await reads.dispatch(device, { op: 'git.status', projectId, area: 'unstaged' })
  )
}

function changeFor(page: ReturnType<typeof mobileGitStatusPageSchema.parse>, displayPath: string) {
  const change = page.items.find((item) => item.displayPath === displayPath)
  if (!change) throw new Error(`Missing Git change for ${displayPath}`)
  return change
}

async function mobileDiff(
  reads: MobileGitReads,
  projectId: string,
  changeId: string,
  statusRevision: string
) {
  return mobileGitDiffSchema.parse(
    await reads.dispatch(device, {
      op: 'git.diff',
      projectId,
      changeId,
      expectedStatusRevision: statusRevision,
    })
  )
}

function fixedWorkingDiff(root: string): string {
  return execFileSync(
    'git',
    [
      '-c',
      'diff.external=',
      '-c',
      'diff.srcPrefix=a/',
      '-c',
      'diff.dstPrefix=b/',
      '-c',
      'diff.noprefix=true',
      '--no-pager',
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--no-color',
      '--no-renames',
      '--no-relative',
      '--no-prefix',
      '--',
      'tracked.txt',
    ],
    { cwd: root, encoding: 'utf8', windowsHide: true }
  )
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { force: true, recursive: true })
})

describe('mobile Git bounded source and diff projection', () => {
  it('evicts old opaque handles and cursors at their hard capacity', () => {
    const store = new MobileGitStore()
    const expected = {
      deviceId: device.deviceId,
      projectId: 'a2222222-2222-4222-8222-222222222222',
      rootKey: 'root',
      statusRevision: 'revision',
    }
    const changeIds: string[] = []
    for (let index = 0; index <= MOBILE_GIT_MAX_CHANGE_BINDINGS; index++) {
      changeIds.push(
        store.remember({
          ...expected,
          targetPath: `path-${index}.txt`,
          sourceHash: `source-${index}`,
          displayPath: `path-${index}.txt`,
          status: 'M',
          area: 'unstaged',
          addedLines: 0,
          removedLines: 0,
          diffAvailable: true,
        }).changeId
      )
    }
    const oldestChange = changeIds[0]
    const newestChange = changeIds.at(-1)
    if (!oldestChange || !newestChange) throw new Error('Expected Git bindings')
    expect(() => store.requireChange(oldestChange, expected)).toThrow('resource_unavailable')
    expect(store.requireChange(newestChange, expected).changeId).toBe(newestChange)

    let oldestCursor: string | null = null
    let newestCursor: string | null = null
    for (let index = 0; index <= MOBILE_GIT_MAX_CURSOR_BINDINGS; index++) {
      const page = store.firstPage(
        expected.deviceId,
        expected.projectId,
        expected.rootKey,
        'unstaged',
        expected.statusRevision,
        Array.from({ length: 101 }, (_, item) => `${index}-${item}`)
      )
      if (index === 0) oldestCursor = page.nextCursor
      newestCursor = page.nextCursor
    }
    if (!oldestCursor || !newestCursor) throw new Error('Expected Git cursors')
    expect(() => store.takeCursor(oldestCursor, { ...expected, area: 'unstaged' })).toThrow(
      'resource_unavailable'
    )
    expect(
      store.takeCursor(newestCursor, { ...expected, area: 'unstaged' }).changeIds
    ).toHaveLength(1)
  })

  it('does not issue a mobile change handle for an oversized untracked source', async () => {
    const { root, project, reads } = await createHarness()
    fs.writeFileSync(path.join(root, 'too-large.txt'), Buffer.alloc(1024 * 1024 + 1, 0x61))

    const page = await status(reads, project.projectId)
    expect(page.items.map((item) => item.displayPath)).not.toContain('too-large.txt')
  })

  it('returns a bounded safe tracked diff with the full diff hash', async () => {
    const { root, project, reads } = await createHarness()
    fs.writeFileSync(path.join(root, 'tracked.txt'), `${'a'.repeat(64 * 1024)}\n`, 'utf8')
    const page = await status(reads, project.projectId)
    const change = changeFor(page, 'tracked.txt')
    const diff = await mobileDiff(reads, project.projectId, change.changeId, page.statusRevision)
    const full = fixedWorkingDiff(root)

    expect(Buffer.byteLength(full, 'utf8')).toBeGreaterThan(MOBILE_GIT_MAX_DIFF_BYTES)
    expect(Buffer.byteLength(diff.diff, 'utf8')).toBeLessThanOrEqual(MOBILE_GIT_MAX_DIFF_BYTES)
    expect(diff.truncated).toBe(true)
    expect(diff.diffHash).toMatch(/^[a-f0-9]{64}$/u)
    expect(diff.diffHash).toBe(createHash('sha256').update(full, 'utf8').digest('hex'))
  }, 30_000)

  it('continues to project a normal working-tree deletion as a diffable D change', async () => {
    const { root, project, reads } = await createHarness()
    fs.rmSync(path.join(root, 'tracked.txt'))
    const page = await status(reads, project.projectId)
    const change = changeFor(page, 'tracked.txt')
    const diff = await mobileDiff(reads, project.projectId, change.changeId, page.statusRevision)

    expect(change.status).toBe('D')
    expect(diff.diff).toContain('-base')
  })
})
