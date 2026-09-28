import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import simpleGit from 'simple-git'
import { afterEach, describe, expect, it } from 'vitest'
import { MobileApprovalV2Broker } from '../electron/mobile/approvalBroker'
import {
  canonicalGitPushBindingHash,
  type MobileGitPushApproval,
  type MobileGitPushBinding,
  type MobileGitPushRegistry,
  type MobileGitPushReceipt as StoredReceipt,
} from '../electron/mobile/gitPushStore'
import { MobileGitReads } from '../electron/mobile/gitReads'
import type { MobileDevice, MobileProjectRef } from '../electron/mobile/store'
import { mobileGitPushReceiptSchema, mobileGitStatusPageSchema } from '../src/lib/mobile/v2'

const roots: string[] = []
const device: MobileDevice = {
  deviceId: 'e1111111-1111-4111-8111-111111111111',
  displayName: 'Push test phone',
  scopes: ['git:read', 'git:push', 'approvals:v2'],
  revoked: false,
  lastSeenAt: null,
}

interface Harness {
  root: string
  remote: string
  git: ReturnType<typeof simpleGit>
  project: MobileProjectRef
  reads: MobileGitReads
  broker: MobileApprovalV2Broker
  receipts: MemoryPushRegistry
}

async function harness(): Promise<Harness> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mobile-git-push-'))
  const remote = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mobile-git-remote-'))
  roots.push(root, remote)
  const git = simpleGit({ baseDir: root })
  await git.init()
  await git.addConfig('user.email', 'test@example.com')
  await git.addConfig('user.name', 'Test User')
  fs.writeFileSync(path.join(root, 'tracked.txt'), 'base\n', 'utf8')
  await git.add('tracked.txt')
  await git.commit('initial')
  await simpleGit({ baseDir: remote }).init(true)
  await git.addRemote('origin', remote)
  const branch = (await git.raw(['branch', '--show-current'])).trim()
  await git.push(['-u', 'origin', branch])
  const project: MobileProjectRef = {
    projectId: 'e2222222-2222-4222-8222-222222222222',
    workspacePath: root,
    displayName: 'Push workspace',
    executionKind: 'local',
    available: true,
  }
  const broker = new MobileApprovalV2Broker()
  const receipts = new MemoryPushRegistry()
  const reads = new MobileGitReads({
    getProjects: () => [project],
    getDevice: (deviceId) => (deviceId === device.deviceId ? device : null),
    isWorkspaceTrusted: () => true,
    pushes: receipts,
    getApprovalBroker: () => broker,
  })
  return { root, remote, git, project, reads, broker, receipts }
}

async function revision(value: Harness): Promise<string> {
  const response = await value.reads.dispatch(
    device,
    { op: 'git.status', projectId: value.project.projectId, area: 'unstaged' },
    randomUUID(),
    ['git_push_v1']
  )
  return mobileGitStatusPageSchema.parse(response).statusRevision
}

async function request(value: Harness) {
  return mobileGitPushReceiptSchema.parse(
    await value.reads.dispatch(
      device,
      {
        op: 'git.push',
        projectId: value.project.projectId,
        expectedStatusRevision: await revision(value),
      },
      randomUUID(),
      ['git_push_v1']
    )
  )
}

function approve(value: Harness, approvalId: string): void {
  const pending = value.broker.get(approvalId)
  if (!pending) throw new Error('Expected push approval')
  expect(value.broker.resolve(approvalId, pending, 'approve')).toBe(true)
}

async function waitFor(value: Harness, receiptId: string, expected: StoredReceipt['state']) {
  for (let attempt = 0; attempt < 1_000; attempt += 1) {
    const current = value.receipts.getById(device.deviceId, receiptId)
    if (current?.state === expected) return
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error(`Timed out waiting for ${expected}`)
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { force: true, recursive: true })
})

describe('mobile Git fixed-upstream push', () => {
  it('hides push until the client opts into the capability', async () => {
    const value = await harness()
    await expect(value.reads.capabilities(device, [value.project], [])).resolves.toEqual(
      new Map([[value.project.projectId, ['status', 'diff']]])
    )
    await expect(
      value.reads.capabilities(device, [value.project], ['git_push_v1'])
    ).resolves.toEqual(new Map([[value.project.projectId, ['status', 'diff', 'push']]]))
  })

  it('pushes only the current branch configured upstream after a fresh approval', async () => {
    const value = await harness()
    fs.writeFileSync(path.join(value.root, 'tracked.txt'), 'mobile commit\n', 'utf8')
    await value.git.add('tracked.txt')
    await value.git.commit('mobile commit')
    const initial = await request(value)
    expect(initial.state).toBe('awaiting_approval')
    if (initial.state !== 'awaiting_approval') throw new Error('Expected approval receipt')
    approve(value, initial.approvalId)
    await waitFor(value, initial.receiptId, 'completed')
    const remoteHead = (
      await simpleGit({ baseDir: value.remote }).raw(['rev-parse', 'HEAD'])
    ).trim()
    expect(remoteHead).toBe(initial.commitId)
  }, 30_000)

  it('records a remote rejection without retrying the push', async () => {
    const value = await harness()
    fs.writeFileSync(path.join(value.root, 'tracked.txt'), 'local commit\n', 'utf8')
    await value.git.add('tracked.txt')
    await value.git.commit('local commit')
    const initial = await request(value)
    if (initial.state !== 'awaiting_approval') throw new Error('Expected approval receipt')
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mobile-git-other-'))
    roots.push(other)
    await simpleGit().clone(value.remote, other)
    const otherGit = simpleGit({ baseDir: other })
    await otherGit.addConfig('user.email', 'other@example.com')
    await otherGit.addConfig('user.name', 'Other User')
    fs.writeFileSync(path.join(other, 'remote.txt'), 'remote advance\n', 'utf8')
    await otherGit.add('remote.txt')
    await otherGit.commit('remote advance')
    await otherGit.push('origin')
    approve(value, initial.approvalId)
    await waitFor(value, initial.receiptId, 'rejected')
    expect(value.receipts.getById(device.deviceId, initial.receiptId)?.state).toBe('rejected')
  }, 30_000)
})

class MemoryPushRegistry implements MobileGitPushRegistry {
  private readonly records = new Map<string, StoredReceipt>()
  begin(binding: MobileGitPushBinding, approval: MobileGitPushApproval): StoredReceipt {
    const key = this.key(binding.deviceId, binding.requestId)
    const hash = canonicalGitPushBindingHash(binding)
    const existing = this.records.get(key)
    if (existing) return { ...existing, isNew: false }
    const record: StoredReceipt = {
      pushId: randomUUID(),
      projectId: binding.projectId,
      branch: binding.branch,
      commitId: binding.commitId,
      bindingHash: hash,
      state: 'awaiting_approval',
      approvalId: approval.approvalId,
      expiresAt: approval.expiresAt,
      pushedAt: null,
      isNew: true,
    }
    this.records.set(key, record)
    return { ...record }
  }
  get(deviceId: string, requestId: string): StoredReceipt | null {
    return this.copy(this.records.get(this.key(deviceId, requestId)))
  }
  getById(deviceId: string, pushId: string): StoredReceipt | null {
    return this.copy(
      [...this.records.entries()].find(
        ([key, value]) => key.startsWith(`${deviceId}:`) && value.pushId === pushId
      )?.[1]
    )
  }
  markExecuting(pushId: string): void {
    this.require(pushId, 'awaiting_approval').state = 'executing'
  }
  complete(pushId: string, pushedAt: string): void {
    const value = this.require(pushId, 'executing')
    value.state = 'completed'
    value.pushedAt = pushedAt
  }
  reject(pushId: string): void {
    this.require(pushId, 'executing').state = 'rejected'
  }
  deny(pushId: string): void {
    this.require(pushId, 'awaiting_approval').state = 'denied'
  }
  markUnknown(pushId: string): void {
    const value = this.find(pushId)
    if (value && value.state !== 'denied') value.state = 'unknown'
  }
  clearDevice(deviceId: string): void {
    for (const key of this.records.keys())
      if (key.startsWith(`${deviceId}:`)) this.records.delete(key)
  }
  private key(deviceId: string, requestId: string): string {
    return `${deviceId}:${requestId}`
  }
  private find(pushId: string): StoredReceipt | undefined {
    return [...this.records.values()].find((value) => value.pushId === pushId)
  }
  private require(pushId: string, state: StoredReceipt['state']): StoredReceipt {
    const value = this.find(pushId)
    if (!value || value.state !== state) throw new Error('Unexpected push state')
    return value
  }
  private copy(value: StoredReceipt | undefined): StoredReceipt | null {
    return value ? { ...value, isNew: false } : null
  }
}
