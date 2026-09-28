import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  mobileWorkspaceFileSaveBeginResponseSchema,
  mobileWorkspaceFileSaveChunkResponseSchema,
} from '../src/lib/mobile/v2'
import {
  createSaveHarness,
  type SaveHarness,
  saveDevice,
  sha256,
} from './mobileWorkspaceSaveHarness'

const harnesses: SaveHarness[] = []
const feature = ['workspace_save_v1'] as const

function harness(content?: string): SaveHarness {
  const value = createSaveHarness(content)
  harnesses.push(value)
  return value
}

function baseHash(value: SaveHarness): string {
  if (!value.resource.revision) throw new Error('save fixture must have a revision')
  return value.resource.revision
}

async function begin(value: SaveHarness, next: string) {
  return mobileWorkspaceFileSaveBeginResponseSchema.parse(
    await value.writes.dispatch(
      saveDevice,
      {
        op: 'workspace.file.save.begin',
        projectId: value.project.projectId,
        resourceId: value.resource.resourceId,
        baseHash: baseHash(value),
        finalHash: sha256(next),
        byteCount: Buffer.byteLength(next),
      },
      randomUUID(),
      feature
    )
  )
}

async function chunk(value: SaveHarness, uploadId: string, sequence: number, text: string) {
  return mobileWorkspaceFileSaveChunkResponseSchema.parse(
    await value.writes.dispatch(
      saveDevice,
      {
        op: 'workspace.file.save.chunk',
        uploadId,
        sequence,
        data: Buffer.from(text).toString('base64'),
      },
      randomUUID(),
      feature
    )
  )
}

afterEach(() => {
  for (const value of harnesses.splice(0)) value.cleanup()
})

describe('mobile workspace save state', () => {
  it('enforces ordered chunk uploads, idempotent duplicates, and cancellation', async () => {
    const value = harness()
    const next = 'first-second\n'
    const started = await begin(value, next)
    await expect(chunk(value, started.uploadId, 1, 'second\n')).rejects.toMatchObject({
      code: 'invalid_request',
    })
    expect(await chunk(value, started.uploadId, 0, 'first-')).toMatchObject({ nextSequence: 1 })
    expect(await chunk(value, started.uploadId, 0, 'first-')).toMatchObject({ nextSequence: 1 })
    await expect(chunk(value, started.uploadId, 0, 'other-')).rejects.toMatchObject({
      code: 'invalid_request',
    })
    await value.writes.dispatch(
      saveDevice,
      { op: 'workspace.file.save.cancel', uploadId: started.uploadId },
      randomUUID(),
      feature
    )
    await expect(chunk(value, started.uploadId, 1, 'second\n')).rejects.toMatchObject({
      code: 'resource_unavailable',
    })
    expect(fs.readFileSync(value.filePath, 'utf8')).toBe('before\n')
  })

  it('reuses a durable begin receipt without creating a second staging target', async () => {
    const value = harness()
    const requestId = randomUUID()
    const payload = {
      op: 'workspace.file.save.begin' as const,
      projectId: value.project.projectId,
      resourceId: value.resource.resourceId,
      baseHash: baseHash(value),
      finalHash: sha256('after\n'),
      byteCount: 6,
    }
    const first = mobileWorkspaceFileSaveBeginResponseSchema.parse(
      await value.writes.dispatch(saveDevice, payload, requestId, feature)
    )
    const second = mobileWorkspaceFileSaveBeginResponseSchema.parse(
      await value.writes.dispatch(saveDevice, payload, requestId, feature)
    )
    expect(second.uploadId).toBe(first.uploadId)
    expect(value.saves.receiptsForTest()).toHaveLength(1)
    expect(fs.existsSync(path.join(value.root, '.uploads', first.uploadId))).toBe(true)
    await expect(
      value.writes.recoverRequest(saveDevice, payload, requestId, feature)
    ).resolves.toMatchObject({
      kind: 'response',
      payload: { uploadId: first.uploadId },
    })
  })

  it('rejects a queued save when scopes, trust, or the device generation change', async () => {
    const scopeLost = harness()
    const scopeUpload = await begin(scopeLost, 'after\n')
    await chunk(scopeLost, scopeUpload.uploadId, 0, 'after\n')
    scopeLost.setCurrentDevice({ ...saveDevice, scopes: ['workspace:read'] })
    await expect(
      scopeLost.writes.dispatch(
        saveDevice,
        { op: 'workspace.file.save.commit', uploadId: scopeUpload.uploadId },
        randomUUID(),
        feature
      )
    ).rejects.toMatchObject({ code: 'scope_denied' })
    expect(fs.readFileSync(scopeLost.filePath, 'utf8')).toBe('before\n')

    const trustLost = harness()
    const trustUpload = await begin(trustLost, 'after\n')
    await chunk(trustLost, trustUpload.uploadId, 0, 'after\n')
    const finalTrustCheck = trustLost.trustCheckCount() + 2
    trustLost.setTrustHooks((count) => {
      if (count === finalTrustCheck) trustLost.setTrusted(false)
    }, null)
    await expect(
      trustLost.writes.dispatch(
        saveDevice,
        { op: 'workspace.file.save.commit', uploadId: trustUpload.uploadId },
        randomUUID(),
        feature
      )
    ).rejects.toMatchObject({ code: 'resource_forbidden' })
    expect(fs.readFileSync(trustLost.filePath, 'utf8')).toBe('before\n')

    const revokedAfterCheck = harness()
    const guardedUpload = await begin(revokedAfterCheck, 'after\n')
    await chunk(revokedAfterCheck, guardedUpload.uploadId, 0, 'after\n')
    const finalGuardCheck = revokedAfterCheck.trustCheckCount() + 2
    revokedAfterCheck.setTrustHooks(null, (count) => {
      if (count === finalGuardCheck) revokedAfterCheck.setCurrentDevice(null)
    })
    await expect(
      revokedAfterCheck.writes.dispatch(
        saveDevice,
        { op: 'workspace.file.save.commit', uploadId: guardedUpload.uploadId },
        randomUUID(),
        feature
      )
    ).rejects.toMatchObject({ code: 'scope_denied' })
    expect(fs.readFileSync(revokedAfterCheck.filePath, 'utf8')).toBe('before\n')
  })

  it('never lets cancellation overtake a committing receipt', async () => {
    const value = harness()
    const started = await begin(value, 'after\n')
    await chunk(value, started.uploadId, 0, 'after\n')
    value.saves.bindCommit(saveDevice.deviceId, started.uploadId, randomUUID())
    await expect(
      value.writes.dispatch(
        saveDevice,
        { op: 'workspace.file.save.cancel', uploadId: started.uploadId },
        randomUUID(),
        feature
      )
    ).rejects.toMatchObject({ code: 'request_in_progress' })
    expect(fs.readFileSync(value.filePath, 'utf8')).toBe('before\n')
  })
})
