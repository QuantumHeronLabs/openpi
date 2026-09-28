import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MobileWorkspaceUploads } from '../electron/mobile/workspaceUploads'
import {
  mobileWorkspaceFileSaveBeginResponseSchema,
  mobileWorkspaceFileSaveChunkResponseSchema,
} from '../src/lib/mobile/v2'
import {
  createSaveHarness,
  type SaveHarness,
  type SaveHarnessOptions,
  saveDevice,
  sha256,
} from './mobileWorkspaceSaveHarness'

const harnesses: SaveHarness[] = []
const feature = ['workspace_save_v1'] as const

function harness(content?: string, options?: SaveHarnessOptions): SaveHarness {
  const value = createSaveHarness(content, options)
  harnesses.push(value)
  return value
}

async function expectRemoved(target: string): Promise<void> {
  for (let attempt = 0; attempt < 25 && fs.existsSync(target); attempt += 1)
    await new Promise<void>((resolve) => setTimeout(resolve, 10))
  expect(fs.existsSync(target)).toBe(false)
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

async function chunk(value: SaveHarness, uploadId: string, text: string) {
  return mobileWorkspaceFileSaveChunkResponseSchema.parse(
    await value.writes.dispatch(
      saveDevice,
      {
        op: 'workspace.file.save.chunk',
        uploadId,
        sequence: 0,
        data: Buffer.from(text).toString('base64'),
      },
      randomUUID(),
      feature
    )
  )
}

afterEach(() => {
  vi.restoreAllMocks()
  for (const value of harnesses.splice(0)) value.cleanup()
})

describe('mobile workspace save durability', () => {
  it('bounds active upload reservations per device and releases cancelled capacity', () => {
    const value = harness()
    const bindings = Array.from({ length: 4 }, () => ({
      deviceId: saveDevice.deviceId,
      projectId: value.project.projectId,
      resourceId: value.resource.resourceId,
      beginRequestId: randomUUID(),
      uploadId: randomUUID(),
      displayPath: 'notes.txt',
      baseHash: baseHash(value),
      finalHash: sha256(randomUUID()),
      byteCount: 1024 * 1024,
    }))
    for (const binding of bindings) value.saves.begin(binding)
    expect(() =>
      value.saves.begin({ ...bindings[0], beginRequestId: randomUUID(), uploadId: randomUUID() })
    ).toThrow(expect.objectContaining({ code: 'payload_too_large' }))
    const first = bindings[0]
    if (!first) throw new Error('expected first reservation')
    value.saves.cancel(saveDevice.deviceId, first.uploadId)
    expect(() =>
      value.saves.begin({ ...first, beginRequestId: randomUUID(), uploadId: randomUUID() })
    ).not.toThrow()
  })

  it('removes source staging for committing saves after restart and editor-state clearing', async () => {
    const restarted = harness()
    const started = await begin(restarted, 'after\n')
    await chunk(restarted, started.uploadId, 'after\n')
    restarted.saves.bindCommit(saveDevice.deviceId, started.uploadId, randomUUID())
    const staged = path.join(restarted.root, '.uploads', started.uploadId)
    expect(fs.existsSync(staged)).toBe(true)
    const afterRestart = new MobileWorkspaceUploads(
      path.join(restarted.root, '.uploads'),
      restarted.saves
    )
    await expect(
      afterRestart.getProgress(saveDevice.deviceId, started.uploadId)
    ).resolves.toBeNull()
    expect(restarted.saves.getUpload(saveDevice.deviceId, started.uploadId)?.state).toBe(
      'uncertain'
    )
    expect(fs.existsSync(staged)).toBe(false)

    const cleared = harness()
    const pending = await begin(cleared, 'after\n')
    const pendingPath = path.join(cleared.root, '.uploads', pending.uploadId)
    expect(fs.existsSync(pendingPath)).toBe(true)
    await cleared.writes.clearDevice(saveDevice.deviceId)
    expect(fs.existsSync(pendingPath)).toBe(false)
  })

  it('expires idle raw staging and clears it during a graceful close', async () => {
    const expired = harness(undefined, { uploadTtlMs: 25 })
    const idle = await begin(expired, 'raw mobile source\n')
    await chunk(expired, idle.uploadId, 'raw mobile source\n')
    const idlePart = path.join(expired.root, '.uploads', idle.uploadId, '0.part')
    expect(fs.readFileSync(idlePart, 'utf8')).toBe('raw mobile source\n')
    await expectRemoved(idlePart)
    expect(expired.saves.getUpload(saveDevice.deviceId, idle.uploadId)?.state).toBe('cancelled')

    const closing = harness()
    const active = await begin(closing, 'close source\n')
    await chunk(closing, active.uploadId, 'close source\n')
    const activePart = path.join(closing.root, '.uploads', active.uploadId, '0.part')
    const closed = closing.uploads.close()
    await closed
    expect(fs.existsSync(activePart)).toBe(false)
    expect(closing.saves.getUpload(saveDevice.deviceId, active.uploadId)?.state).toBe('cancelled')
  })

  it('replays only a provable durable commit and never retries an unknown outcome', async () => {
    const proven = harness()
    const final = 'recovered content\n'
    const uploadId = randomUUID()
    const requestId = randomUUID()
    proven.saves.begin({
      deviceId: saveDevice.deviceId,
      projectId: proven.project.projectId,
      resourceId: proven.resource.resourceId,
      beginRequestId: randomUUID(),
      uploadId,
      displayPath: 'notes.txt',
      baseHash: baseHash(proven),
      finalHash: sha256(final),
      byteCount: Buffer.byteLength(final),
    })
    proven.saves.markReady(saveDevice.deviceId, uploadId)
    proven.saves.bindCommit(saveDevice.deviceId, uploadId, requestId)
    fs.writeFileSync(proven.filePath, final)
    proven.resources.remember({
      projectId: proven.project.projectId,
      origin: 'local',
      targetPath: proven.filePath,
      displayPath: 'notes.txt',
      kind: 'file',
      size: Buffer.byteLength(final),
      revision: sha256(final),
    })
    await expect(
      proven.writes.recoverRequest(
        saveDevice,
        { op: 'workspace.file.save.commit', uploadId },
        requestId,
        feature
      )
    ).resolves.toMatchObject({ kind: 'response', payload: { finalHash: sha256(final) } })

    const unknown = harness()
    const unknownUpload = randomUUID()
    const unknownRequest = randomUUID()
    unknown.saves.begin({
      deviceId: saveDevice.deviceId,
      projectId: unknown.project.projectId,
      resourceId: unknown.resource.resourceId,
      beginRequestId: randomUUID(),
      uploadId: unknownUpload,
      displayPath: 'notes.txt',
      baseHash: baseHash(unknown),
      finalHash: sha256('unwritten\n'),
      byteCount: 10,
    })
    unknown.saves.markReady(saveDevice.deviceId, unknownUpload)
    unknown.saves.bindCommit(saveDevice.deviceId, unknownUpload, unknownRequest)
    await expect(
      unknown.writes.recoverRequest(
        saveDevice,
        { op: 'workspace.file.save.commit', uploadId: unknownUpload },
        unknownRequest,
        feature
      )
    ).resolves.toEqual({ kind: 'unknown' })
    expect(fs.readFileSync(unknown.filePath, 'utf8')).toBe('before\n')
  })

  it('keeps the receipt uncertain if a post-rename durable update fails', async () => {
    const value = harness()
    const final = 'after\n'
    const started = await begin(value, final)
    await chunk(value, started.uploadId, final)
    const remember = value.resources.remember.bind(value.resources)
    vi.spyOn(value.resources, 'remember').mockImplementation((input) => {
      if (input.revision === sha256(final)) throw new Error('simulated durable-store failure')
      return remember(input)
    })
    await expect(
      value.writes.dispatch(
        saveDevice,
        { op: 'workspace.file.save.commit', uploadId: started.uploadId },
        randomUUID(),
        feature
      )
    ).rejects.toMatchObject({ code: 'request_outcome_unknown' })
    expect(fs.readFileSync(value.filePath, 'utf8')).toBe(final)
    expect(value.saves.getUpload(saveDevice.deviceId, started.uploadId)?.state).toBe('uncertain')
  })
})
