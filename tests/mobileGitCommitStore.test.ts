import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  type MobileGitCommitBinding,
  MobileGitCommitBindingCollisionError,
} from '../electron/mobile/gitCommitStore'
import { MobileStore } from '../electron/mobile/store'

const directories: string[] = []

afterEach(() => {
  for (const directory of directories.splice(0))
    fs.rmSync(directory, { recursive: true, force: true })
})

function storePath(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mobile-git-commit-'))
  directories.push(directory)
  return path.join(directory, 'mobile.sqlite')
}

function binding(deviceId: string, requestId = 'request-1'): MobileGitCommitBinding {
  return {
    deviceId,
    requestId,
    projectId: 'project-1',
    expectedStatusRevision: 'a'.repeat(64),
    stagedSetDigest: 'b'.repeat(64),
    changeIds: ['change-2', 'change-1'],
    messageHash: 'c'.repeat(64),
  }
}

function approval() {
  return { approvalId: 'approval-1', expiresAt: '2026-08-10T12:01:00.000Z' }
}

describe('MobileGitCommitStore', () => {
  it('persists an awaiting approval receipt and rejects a changed request binding', () => {
    const databasePath = storePath()
    const first = new MobileStore(databasePath)
    const device = first.createDevice('Commit phone', ['git:commit'])
    const initial = first.gitCommits.begin(binding(device.device.deviceId), approval())
    expect(initial).toMatchObject({ state: 'awaiting_approval', isNew: true })
    expect(first.gitCommits.begin(binding(device.device.deviceId), approval())).toMatchObject({
      commitId: initial.commitId,
      isNew: false,
    })
    expect(() =>
      first.gitCommits.begin(
        { ...binding(device.device.deviceId), messageHash: 'd'.repeat(64) },
        approval()
      )
    ).toThrow(MobileGitCommitBindingCollisionError)
    first.close()

    const reopened = new MobileStore(databasePath)
    const recovered = reopened.gitCommits.getById(device.device.deviceId, initial.commitId)
    expect(recovered).toMatchObject({
      commitId: initial.commitId,
      projectId: 'project-1',
      state: 'awaiting_approval',
      approvalId: 'approval-1',
      expiresAt: '2026-08-10T12:01:00.000Z',
    })
    if (!recovered) throw new Error('missing durable commit receipt')
    reopened.gitCommits.markUnknown(recovered.commitId)
    expect(reopened.gitCommits.get(device.device.deviceId, 'request-1')?.state).toBe('unknown')
    reopened.close()
  })

  it('records only a completed sanitized receipt after execution', () => {
    const databasePath = storePath()
    const database = new MobileStore(databasePath)
    const device = database.createDevice('Commit phone', ['git:commit'])
    const receipt = database.gitCommits.begin(binding(device.device.deviceId), approval())
    database.gitCommits.markExecuting(receipt.commitId)
    database.gitCommits.complete(receipt.commitId, {
      receiptId: 'commit-receipt-1',
      projectId: 'project-1',
      statusRevision: 'e'.repeat(64),
      committedAt: '2026-08-10T12:00:30.000Z',
    })
    expect(database.gitCommits.get(device.device.deviceId, 'request-1')?.result).toEqual({
      receiptId: 'commit-receipt-1',
      projectId: 'project-1',
      statusRevision: 'e'.repeat(64),
      committedAt: '2026-08-10T12:00:30.000Z',
    })
    database.close()
  })

  it('records denial, expiry, and device clearing without replaying a commit', () => {
    const databasePath = storePath()
    const database = new MobileStore(databasePath)
    const device = database.createDevice('Commit phone', ['git:commit'])
    const denied = database.gitCommits.begin(binding(device.device.deviceId), approval())
    database.gitCommits.deny(denied.commitId)
    expect(database.gitCommits.get(device.device.deviceId, 'request-1')?.state).toBe('denied')
    database.gitCommits.begin(binding(device.device.deviceId, 'request-2'), approval())
    database.gitCommits.expire(Date.now() + 31 * 24 * 60 * 60_000)
    expect(database.gitCommits.get(device.device.deviceId, 'request-2')).toBeNull()
    database.gitCommits.begin(binding(device.device.deviceId, 'request-3'), approval())
    database.gitCommits.clearDevice(device.device.deviceId)
    expect(database.gitCommits.get(device.device.deviceId, 'request-3')).toBeNull()
    database.close()
  })
})
