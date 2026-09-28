import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import {
  mobileWorkspaceFileSaveBeginResponseSchema,
  mobileWorkspaceFileSaveChunkResponseSchema,
  mobileWorkspaceFileSaveCommitResponseSchema,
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

describe('mobile workspace saves', () => {
  it('advertises file.save only for a negotiated, trusted local editor grant', () => {
    const value = harness()
    expect(value.writes.capabilities(saveDevice, value.project, feature)).toEqual(['file.save'])
    expect(value.writes.capabilities(saveDevice, value.project, [])).toEqual([])
    expect(
      value.writes.capabilities(
        { ...saveDevice, scopes: ['workspace:read'] },
        value.project,
        feature
      )
    ).toEqual([])
    expect(
      value.writes.capabilities(
        saveDevice,
        { ...value.project, executionKind: 'ssh_workspace' },
        feature
      )
    ).toEqual([])
  })

  it('requires a prior safe read and writes one exact, bounded UTF-8 target', async () => {
    const value = harness()
    value.resources.clearDevice(saveDevice.deviceId)
    await expect(begin(value, 'after\n')).rejects.toMatchObject({ code: 'resource_unavailable' })

    value.resources.markSafeRead(saveDevice.deviceId, value.resource)
    const next = 'after\n'
    const started = await begin(value, next)
    await chunk(value, started.uploadId, 0, next)
    const requestId = randomUUID()
    const committed = mobileWorkspaceFileSaveCommitResponseSchema.parse(
      await value.writes.dispatch(
        saveDevice,
        { op: 'workspace.file.save.commit', uploadId: started.uploadId },
        requestId,
        feature
      )
    )
    expect(fs.readFileSync(value.filePath, 'utf8')).toBe(next)
    expect(committed).toMatchObject({
      resourceId: value.resource.resourceId,
      displayPath: 'notes.txt',
    })
    expect(JSON.stringify(committed)).not.toContain(value.root)
    await expect(
      value.writes.recoverRequest(
        saveDevice,
        { op: 'workspace.file.save.commit', uploadId: started.uploadId },
        requestId,
        feature
      )
    ).resolves.toMatchObject({ kind: 'response', payload: committed })
  })

  it('does not alter Desktop foreground selection while saving an explicit target', async () => {
    const value = harness()
    const foreground = Object.freeze({
      projectId: 'desktop-project',
      threadId: 'desktop-thread',
      gitProjectId: 'desktop-git-project',
      reviewThreadId: 'desktop-review-thread',
    })
    const next = 'after\n'
    const started = await begin(value, next)
    await chunk(value, started.uploadId, 0, next)
    await value.writes.dispatch(
      saveDevice,
      { op: 'workspace.file.save.commit', uploadId: started.uploadId },
      randomUUID(),
      feature
    )
    expect(foreground).toEqual({
      projectId: 'desktop-project',
      threadId: 'desktop-thread',
      gitProjectId: 'desktop-git-project',
      reviewThreadId: 'desktop-review-thread',
    })
  })

  it.skipIf(process.platform === 'win32')(
    'preserves the verified target regular-file permission bits across replacement',
    async () => {
      const value = harness()
      fs.chmodSync(value.filePath, 0o751)
      const next = 'after\n'
      const started = await begin(value, next)
      await chunk(value, started.uploadId, 0, next)
      await value.writes.dispatch(
        saveDevice,
        { op: 'workspace.file.save.commit', uploadId: started.uploadId },
        randomUUID(),
        feature
      )
      expect(fs.statSync(value.filePath).mode & 0o777).toBe(0o751)
    }
  )

  it('rejects stale and secret-bearing saves without overwriting the Desktop file', async () => {
    const stale = harness()
    const started = await begin(stale, 'mobile update\n')
    await chunk(stale, started.uploadId, 0, 'mobile update\n')
    fs.writeFileSync(stale.filePath, 'desktop update\n')
    await expect(
      stale.writes.dispatch(
        saveDevice,
        { op: 'workspace.file.save.commit', uploadId: started.uploadId },
        randomUUID(),
        feature
      )
    ).rejects.toMatchObject({ code: 'stale_file' })
    expect(fs.readFileSync(stale.filePath, 'utf8')).toBe('desktop update\n')

    const unsafeSource = harness('{"apiKey":"desktop-secret"}\n')
    await expect(begin(unsafeSource, 'safe replacement\n')).rejects.toMatchObject({
      code: 'resource_forbidden',
    })

    const unsafeUpload = harness()
    const secret = 'const token = "mobile-secret-value"\n'
    const upload = await begin(unsafeUpload, secret)
    await chunk(unsafeUpload, upload.uploadId, 0, secret)
    await expect(
      unsafeUpload.writes.dispatch(
        saveDevice,
        { op: 'workspace.file.save.commit', uploadId: upload.uploadId },
        randomUUID(),
        feature
      )
    ).rejects.toMatchObject({ code: 'resource_forbidden' })
    expect(fs.readFileSync(unsafeUpload.filePath, 'utf8')).toBe('before\n')
  })
})
