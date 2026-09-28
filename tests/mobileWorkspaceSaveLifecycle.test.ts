import { randomUUID } from 'node:crypto'
import type { PathLike } from 'node:fs'
import fs from 'node:fs'
import fsPromises from 'node:fs/promises'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { closeMobileWorkspaceService } from '../electron/mobile/workspaceService'
import { closeMobileWorkspaceBeforeStore } from '../electron/mobile/workspaceShutdown'
import { mobileWorkspaceFileSaveBeginResponseSchema } from '../src/lib/mobile/v2'
import {
  createSaveHarness,
  type SaveHarness,
  saveDevice,
  sha256,
} from './mobileWorkspaceSaveHarness'

const harnesses: SaveHarness[] = []
const feature = ['workspace_save_v1'] as const

interface Gate {
  release: (() => void) | null
  wait: Promise<void>
}

function gate(): Gate {
  const value: Gate = { release: null, wait: Promise.resolve() }
  value.wait = new Promise<void>((resolve) => {
    value.release = resolve
  })
  return value
}

function harness(): SaveHarness {
  const value = createSaveHarness()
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

afterEach(() => {
  vi.restoreAllMocks()
  for (const value of harnesses.splice(0)) value.cleanup()
})

describe('mobile workspace upload lifecycle', () => {
  it('linearizes close against held begin guards and in-flight chunk writes', async () => {
    const blockedBegin = harness()
    const beginUploadId = randomUUID()
    const beginContent = 'begin source\n'
    const beginBarrier: { release: (() => void) | null } = { release: null }
    const beginStarted = new Promise<void>((resolve) => {
      beginBarrier.release = resolve
    })
    const beginGate = gate()
    const begun = blockedBegin.uploads.begin(
      {
        deviceId: saveDevice.deviceId,
        projectId: blockedBegin.project.projectId,
        resourceId: blockedBegin.resource.resourceId,
        beginRequestId: randomUUID(),
        uploadId: beginUploadId,
        displayPath: 'notes.txt',
        baseHash: baseHash(blockedBegin),
        finalHash: sha256(beginContent),
        byteCount: Buffer.byteLength(beginContent),
      },
      async () => {
        beginBarrier.release?.()
        await beginGate.wait
      }
    )
    await beginStarted
    const beginClose = blockedBegin.uploads.close()
    const releaseBegin = beginGate.release
    if (!releaseBegin) throw new Error('begin guard did not block')
    releaseBegin()
    await expect(begun).rejects.toMatchObject({ code: 'internal_unavailable' })
    await beginClose
    expect(fs.existsSync(path.join(blockedBegin.root, '.uploads', beginUploadId))).toBe(false)

    const blockedChunk = harness()
    const chunkContent = 'chunk source\n'
    const started = await begin(blockedChunk, chunkContent)
    const chunkBarrier: { release: (() => void) | null } = { release: null }
    const chunkStarted = new Promise<void>((resolve) => {
      chunkBarrier.release = resolve
    })
    const chunkGate = gate()
    let guardCalls = 0
    const writing = blockedChunk.uploads.chunk(
      saveDevice.deviceId,
      started.uploadId,
      0,
      Buffer.from(chunkContent).toString('base64'),
      async () => {
        guardCalls += 1
        if (guardCalls !== 2) return
        chunkBarrier.release?.()
        await chunkGate.wait
      }
    )
    await chunkStarted
    const chunkPart = path.join(blockedChunk.root, '.uploads', started.uploadId, '0.part')
    expect(fs.readFileSync(chunkPart, 'utf8')).toBe(chunkContent)
    let closeFinished = false
    const chunkClose = blockedChunk.uploads.close().then(() => {
      closeFinished = true
    })
    await Promise.resolve()
    expect(closeFinished).toBe(false)
    const release = chunkGate.release
    if (!release) throw new Error('chunk guard did not block')
    release()
    await expect(writing).rejects.toMatchObject({ code: 'internal_unavailable' })
    await chunkClose
    expect(fs.existsSync(chunkPart)).toBe(false)
    expect(blockedChunk.saves.getUpload(saveDevice.deviceId, started.uploadId)?.state).toBe(
      'cancelled'
    )
  })

  it('records an uncertain receipt when bounded shutdown cleanup cannot remove source bytes', async () => {
    const value = harness()
    const started = await begin(value, 'locked source\n')
    await value.uploads.chunk(
      saveDevice.deviceId,
      started.uploadId,
      0,
      Buffer.from('locked source\n').toString('base64')
    )
    const remove = vi.spyOn(fsPromises, 'rm').mockRejectedValue(new Error('simulated lock'))
    await value.uploads.close()
    expect(remove).toHaveBeenCalledTimes(3)
    expect(value.saves.getUpload(saveDevice.deviceId, started.uploadId)?.state).toBe('uncertain')
  })

  it('drains an in-flight save before closing its durable store', async () => {
    const value = harness()
    const next = 'written during the issued rename\n'
    const started = await begin(value, next)
    await value.uploads.chunk(
      saveDevice.deviceId,
      started.uploadId,
      0,
      Buffer.from(next).toString('base64')
    )
    const renameGate = gate()
    const originalRename = fsPromises.rename
    let notifyRename: (() => void) | null = null
    const renameStarted = new Promise<void>((resolve) => {
      notifyRename = resolve
    })
    vi.spyOn(fsPromises, 'rename').mockImplementation(async (from: PathLike, to: PathLike) => {
      notifyRename?.()
      await renameGate.wait
      await originalRename(from, to)
    })
    const committing = value.writes.dispatch(
      saveDevice,
      { op: 'workspace.file.save.commit', uploadId: started.uploadId },
      randomUUID(),
      feature
    )
    await renameStarted
    let storeClosed = false
    const shutdown = closeMobileWorkspaceBeforeStore(
      { close: () => closeMobileWorkspaceService(value.writes, value.uploads) },
      { close: () => (storeClosed = true) }
    )
    await Promise.resolve()
    expect(storeClosed).toBe(false)
    expect(fs.readFileSync(value.filePath, 'utf8')).toBe('before\n')
    const releaseRename = renameGate.release
    if (!releaseRename) throw new Error('rename did not block')
    releaseRename()
    await committing
    await shutdown
    expect(storeClosed).toBe(true)
    expect(fs.readFileSync(value.filePath, 'utf8')).toBe(next)
  })
})
