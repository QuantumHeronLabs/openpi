import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import simpleGit from 'simple-git'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  MOBILE_APPROVAL_V2_TTL_MS,
  MobileApprovalV2Broker,
} from '../electron/mobile/approvalBroker'
import type { MobileGitCommitReceipt as StoredReceipt } from '../electron/mobile/gitCommitStore'
import { MobileGitReads } from '../electron/mobile/gitReads'
import type { MobileDevice, MobileProjectRef } from '../electron/mobile/store'
import { mobileGitCommitPreviewSchema, mobileGitCommitReceiptSchema } from '../src/lib/mobile/v2'
import { MemoryGitCommitRegistry } from './mobileGitCommitRegistry'

const roots: string[] = []
const device: MobileDevice = {
  deviceId: 'c1111111-1111-4111-8111-111111111111',
  displayName: 'Commit test phone',
  scopes: ['git:read', 'git:commit', 'approvals:v2'],
  revoked: false,
  lastSeenAt: null,
}

interface Harness {
  root: string
  git: ReturnType<typeof simpleGit>
  project: MobileProjectRef
  reads: MobileGitReads
  broker: MobileApprovalV2Broker
  receipts: MemoryGitCommitRegistry
}

async function createHarness(): Promise<Harness> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mobile-git-commit-'))
  roots.push(root)
  const git = simpleGit({ baseDir: root })
  await git.init()
  await git.addConfig('user.email', 'test@example.com')
  await git.addConfig('user.name', 'Test User')
  fs.writeFileSync(path.join(root, 'reviewed.txt'), 'base\n', 'utf8')
  fs.writeFileSync(path.join(root, 'other.txt'), 'base\n', 'utf8')
  await git.add(['reviewed.txt', 'other.txt'])
  await git.commit('initial')
  const project: MobileProjectRef = {
    projectId: 'c2222222-2222-4222-8222-222222222222',
    workspacePath: root,
    displayName: 'Commit workspace',
    executionKind: 'local',
    available: true,
  }
  const broker = new MobileApprovalV2Broker()
  const receipts = new MemoryGitCommitRegistry()
  const reads = new MobileGitReads({
    getProjects: () => [project],
    getDevice: (deviceId) => (deviceId === device.deviceId ? device : null),
    isWorkspaceTrusted: () => true,
    commits: receipts,
    getApprovalBroker: () => broker,
  })
  return { root, git, project, reads, broker, receipts }
}

async function preview(harness: Harness) {
  return mobileGitCommitPreviewSchema.parse(
    await harness.reads.dispatch(
      device,
      { op: 'git.commit.preview', projectId: harness.project.projectId },
      undefined,
      ['git_commit_v1']
    )
  )
}

async function requestCommit(
  harness: Harness,
  manifest: ReturnType<typeof mobileGitCommitPreviewSchema.parse>
) {
  return mobileGitCommitReceiptSchema.parse(
    await harness.reads.dispatch(
      device,
      {
        op: 'git.commit',
        projectId: harness.project.projectId,
        changeIds: manifest.items.map((item) => item.changeId),
        expectedStatusRevision: manifest.statusRevision,
        expectedStagedSetDigest: manifest.stagedSetDigest,
        message: 'Mobile reviewed commit',
      },
      randomUUID(),
      ['git_commit_v1']
    )
  )
}

function approve(harness: Harness, approvalId: string): void {
  const pending = harness.broker.get(approvalId)
  if (!pending) throw new Error('Expected a pending mobile approval')
  expect(
    harness.broker.resolve(
      approvalId,
      {
        projectId: pending.projectId,
        threadId: pending.threadId,
        origin: pending.origin,
        epoch: pending.epoch,
        revision: pending.revision,
        operationKind: pending.operationKind,
        operationHash: pending.operationHash,
      },
      'approve'
    )
  ).toBe(true)
}

async function waitForState(
  registry: MemoryGitCommitRegistry,
  deviceId: string,
  receiptId: string,
  state: StoredReceipt['state']
): Promise<void> {
  let current: StoredReceipt | null = null
  for (let attempt = 0; attempt < 1_000; attempt += 1) {
    current = registry.getById(deviceId, receiptId)
    if (current?.state === state) return
    await new Promise<void>((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(`Timed out waiting for ${state}; current state is ${current?.state ?? 'missing'}`)
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { force: true, recursive: true })
})

describe('mobile Git reviewed commits', () => {
  it('hides commit from older clients that do not negotiate the v8 feature', async () => {
    const harness = await createHarness()
    await expect(
      harness.reads.capabilities(device, [harness.project], ['git_stage_v1'])
    ).resolves.toEqual(new Map([[harness.project.projectId, ['status', 'diff']]]))
    await expect(
      harness.reads.capabilities(device, [harness.project], ['git_commit_v1'])
    ).resolves.toEqual(new Map([[harness.project.projectId, ['status', 'diff', 'commit']]]))
  })

  it('commits only the approved reviewed staged set after the broker approval', async () => {
    const harness = await createHarness()
    fs.writeFileSync(path.join(harness.root, 'reviewed.txt'), 'reviewed\n', 'utf8')
    fs.writeFileSync(path.join(harness.root, 'other.txt'), 'unreviewed\n', 'utf8')
    await harness.git.add('reviewed.txt')
    const manifest = await preview(harness)
    expect(manifest.items.map((item) => item.displayPath)).toEqual(['reviewed.txt'])

    const initial = await requestCommit(harness, manifest)
    expect(initial.state).toBe('awaiting_approval')
    if (initial.state !== 'awaiting_approval') throw new Error('Expected an approval receipt')
    approve(harness, initial.approvalId)
    await waitForState(harness.receipts, device.deviceId, initial.receiptId, 'completed')

    const receipt = mobileGitCommitReceiptSchema.parse(
      await harness.reads.dispatch(
        device,
        {
          op: 'git.commit.receipt',
          projectId: harness.project.projectId,
          receiptId: initial.receiptId,
        },
        undefined,
        ['git_commit_v1']
      )
    )
    expect(receipt.state).toBe('completed')
    expect((await harness.git.log()).latest?.message).toBe('Mobile reviewed commit')
    expect(await harness.git.show(['HEAD:reviewed.txt'])).toBe('reviewed\n')
    expect((await harness.git.diff(['--cached', '--name-only'])).trim()).toBe('')
    expect((await harness.git.diff(['--name-only'])).trim()).toBe('other.txt')
  }, 30_000)

  it('does not commit after an approved request reaches its deadline in the Git queue', async () => {
    const harness = await createHarness()
    fs.writeFileSync(path.join(harness.root, 'reviewed.txt'), 'reviewed\n', 'utf8')
    await harness.git.add('reviewed.txt')
    const startedAt = 1_700_000_000_000
    const now = vi.spyOn(Date, 'now').mockReturnValue(startedAt)

    try {
      const initial = await requestCommit(harness, await preview(harness))
      if (initial.state !== 'awaiting_approval') throw new Error('Expected an approval receipt')
      approve(harness, initial.approvalId)
      now.mockReturnValue(startedAt + MOBILE_APPROVAL_V2_TTL_MS)
      await waitForState(harness.receipts, device.deviceId, initial.receiptId, 'unknown')

      expect((await harness.git.log()).latest?.message).toBe('initial')
      expect((await harness.git.diff(['--cached', '--name-only'])).trim()).toBe('reviewed.txt')
    } finally {
      now.mockRestore()
    }
  }, 30_000)

  it('marks an approval stale when another staged file appears before execution', async () => {
    const harness = await createHarness()
    fs.writeFileSync(path.join(harness.root, 'reviewed.txt'), 'reviewed\n', 'utf8')
    await harness.git.add('reviewed.txt')
    const initial = await requestCommit(harness, await preview(harness))
    if (initial.state !== 'awaiting_approval') throw new Error('Expected an approval receipt')
    fs.writeFileSync(path.join(harness.root, 'other.txt'), 'new staged bytes\n', 'utf8')
    await harness.git.add('other.txt')
    approve(harness, initial.approvalId)
    await waitForState(harness.receipts, device.deviceId, initial.receiptId, 'unknown')

    expect((await harness.git.log()).latest?.message).toBe('initial')
    expect((await harness.git.diff(['--cached', '--name-only'])).trim().split('\n').sort()).toEqual(
      ['other.txt', 'reviewed.txt']
    )
  }, 30_000)

  it.each([
    ['hidden', '.env', Buffer.from('MODE=development\n')],
    ['secret-bearing', 'safe.txt', Buffer.from('api_key=not-for-mobile\n')],
    ['binary', 'binary.bin', Buffer.from([0, 1, 2])],
  ])('rejects a %s staged entry before it can be committed', async (_kind, name, contents) => {
    const harness = await createHarness()
    fs.writeFileSync(path.join(harness.root, name), contents)
    await harness.git.add(name)

    await expect(preview(harness)).rejects.toMatchObject({ code: 'resource_unavailable' })
  })

  it('rejects an unmerged staged entry before offering commit approval', async () => {
    const harness = await createHarness()
    await harness.git.checkoutLocalBranch('conflict-left')
    fs.writeFileSync(path.join(harness.root, 'reviewed.txt'), 'left\n', 'utf8')
    await harness.git.add('reviewed.txt')
    await harness.git.commit('left')
    await harness.git.checkout('master')
    await harness.git.checkoutLocalBranch('conflict-right')
    fs.writeFileSync(path.join(harness.root, 'reviewed.txt'), 'right\n', 'utf8')
    await harness.git.add('reviewed.txt')
    await harness.git.commit('right')

    await expect(harness.git.merge(['conflict-left'])).rejects.toThrow()
    await expect(preview(harness)).rejects.toMatchObject({ code: 'resource_unavailable' })
  })
})
