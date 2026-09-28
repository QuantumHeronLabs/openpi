import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { parseMobileClientFeatures } from '../electron/mobile/clientFeatures'
import { projectV2Response, requiredScope } from '../electron/mobile/gatewaySupport'
import {
  mobileV2ProjectSchema,
  mobileV2RequestSchema,
  mobileWorkspaceFileReadSchema,
  mobileWorkspaceFileSaveBeginResponseSchema,
  mobileWorkspaceFileSaveChunkResponseSchema,
  mobileWorkspaceFileSaveChunkSchema,
  mobileWorkspaceFileSaveCommitResponseSchema,
} from '../src/lib/mobile/v2'

describe('mobile workspace protocol', () => {
  const base = { protocolVersion: 2 as const, kind: 'request' as const, requestId: randomUUID() }
  const projectId = '11111111-1111-4111-8111-111111111111'

  it('accepts only opaque bounded workspace targets and literal search', () => {
    expect(
      mobileV2RequestSchema.safeParse({
        ...base,
        payload: { op: 'workspace.tree', projectId, directoryId: randomUUID() },
      }).success
    ).toBe(true)
    expect(
      mobileV2RequestSchema.safeParse({
        ...base,
        payload: {
          op: 'workspace.file.read',
          projectId,
          resourceId: randomUUID(),
          absolutePath: 'C:\\private\\file.txt',
        },
      }).success
    ).toBe(false)
    expect(
      mobileV2RequestSchema.safeParse({
        ...base,
        payload: { op: 'workspace.search', projectId, query: '[literal]' },
      }).success
    ).toBe(true)
    expect(
      mobileV2RequestSchema.safeParse({
        ...base,
        payload: { op: 'workspace.search', projectId, query: ' '.repeat(257) },
      }).success
    ).toBe(false)
    expect(
      mobileV2RequestSchema.safeParse({
        ...base,
        payload: { op: 'workspace.file.read', projectId, resourceId: randomUUID(), offset: 1024 },
      }).success
    ).toBe(true)
  })

  it('maps all workspace reads to the optional read scope', () => {
    expect(requiredScope('workspace.tree')).toBe('workspace:read')
    expect(requiredScope('workspace.search')).toBe('workspace:read')
    expect(requiredScope('workspace.file.read')).toBe('workspace:read')
  })

  it('accepts only strict, canonical bounded save frames', () => {
    expect(
      mobileV2RequestSchema.safeParse({
        ...base,
        payload: {
          op: 'workspace.file.save.begin',
          projectId,
          resourceId: randomUUID(),
          baseHash: 'a'.repeat(64),
          finalHash: 'b'.repeat(64),
          byteCount: 1,
        },
      }).success
    ).toBe(true)
    expect(
      mobileV2RequestSchema.safeParse({
        ...base,
        payload: {
          op: 'workspace.file.save.begin',
          projectId,
          resourceId: randomUUID(),
          baseHash: 'A'.repeat(64),
          finalHash: 'b'.repeat(64),
          byteCount: 1,
        },
      }).success
    ).toBe(false)
    expect(
      mobileWorkspaceFileSaveChunkSchema.safeParse({
        op: 'workspace.file.save.chunk',
        uploadId: randomUUID(),
        sequence: 0,
        data: 'YQ==',
      }).success
    ).toBe(true)
    expect(
      mobileWorkspaceFileSaveChunkSchema.safeParse({
        op: 'workspace.file.save.chunk',
        uploadId: randomUUID(),
        sequence: 0,
        data: 'YR==',
      }).success
    ).toBe(false)
    expect(
      mobileWorkspaceFileSaveChunkSchema.safeParse({
        op: 'workspace.file.save.chunk',
        uploadId: randomUUID(),
        sequence: 0,
        data: 'YQ==',
        absolutePath: 'C:\\private\\source',
      }).success
    ).toBe(false)
    expect(requiredScope('workspace.file.save.begin')).toBe('workspace:write')
    expect(requiredScope('workspace.file.save.chunk')).toBe('workspace:write')
    expect(requiredScope('workspace.file.save.commit')).toBe('workspace:write')
    expect(requiredScope('workspace.file.save.cancel')).toBe('workspace:write')
  })

  it('keeps negotiated save support per connection and filters malformed hints', () => {
    expect(
      parseMobileClientFeatures(
        { kind: 'auth', clientFeatures: ['unknown_future_hint', 'workspace_save_v1'] },
        2
      )
    ).toEqual(['workspace_save_v1'])
    expect(
      parseMobileClientFeatures({ kind: 'pair.begin', clientFeatures: ['workspace_save_v1'] }, 2)
    ).toEqual(['workspace_save_v1'])
    expect(parseMobileClientFeatures({ kind: 'auth', clientFeatures: [7] }, 2)).toEqual([])
    expect(
      parseMobileClientFeatures({ kind: 'auth', clientFeatures: ['workspace_save_v1'] }, 1)
    ).toEqual([])
  })

  it('keeps paths and raw fields out of the mobile-safe response projection', () => {
    const resourceId = randomUUID()
    const response = projectV2Response('workspace.file.read', {
      resourceId,
      displayPath: 'src/App.kt',
      content: 'safe text',
      offset: 0,
      nextOffset: null,
      size: 9,
      revision: 'a'.repeat(64),
      eof: true,
      absolutePath: 'C:\\private\\src\\App.kt',
      command: 'cat secret',
    })
    const parsed = mobileWorkspaceFileReadSchema.parse(response)
    expect(parsed.displayPath).toBe('src/App.kt')
    expect(JSON.stringify(parsed)).not.toContain('C:\\private')
    expect(JSON.stringify(parsed)).not.toContain('cat secret')
    expect(
      mobileWorkspaceFileReadSchema.safeParse({ ...parsed, nextOffset: 10, eof: true }).success
    ).toBe(false)
    expect(
      mobileWorkspaceFileReadSchema.safeParse({
        ...parsed,
        displayPath: 'C:/private/src/App.kt',
      }).success
    ).toBe(false)
    expect(
      mobileWorkspaceFileReadSchema.safeParse({
        ...parsed,
        displayPath: 'C:relative-but-drive-qualified.txt',
      }).success
    ).toBe(false)
  })

  it('projects save receipts through a strict sanitizer without source data', () => {
    const resourceId = randomUUID()
    const response = projectV2Response('workspace.file.save.commit', {
      receiptId: randomUUID(),
      resourceId,
      displayPath: 'src/App.kt',
      size: 12,
      revision: 'a'.repeat(64),
      finalHash: 'a'.repeat(64),
      absolutePath: 'C:\\private\\src\\App.kt',
      source: 'const token = secret',
      uploadPath: 'C:\\private\\uploads',
    })
    const parsed = mobileWorkspaceFileSaveCommitResponseSchema.parse(response)
    expect(parsed.resourceId).toBe(resourceId)
    expect(JSON.stringify(parsed)).not.toContain('private')
    expect(JSON.stringify(parsed)).not.toContain('secret')
    expect(
      projectV2Response('workspace.file.save.commit', {
        ...parsed,
        revision: 'b'.repeat(64),
      })
    ).toBeNull()
  })

  it('rejects impossible save progress and mismatched durable revisions', () => {
    const uploadId = randomUUID()
    const resourceId = randomUUID()
    const begin = {
      uploadId,
      resourceId,
      displayPath: 'src/App.kt',
      size: 4,
      baseHash: 'a'.repeat(64),
      finalHash: 'b'.repeat(64),
      receivedBytes: 0,
      nextSequence: 0,
    }
    expect(mobileWorkspaceFileSaveBeginResponseSchema.safeParse(begin).success).toBe(true)
    expect(
      mobileWorkspaceFileSaveBeginResponseSchema.safeParse({ ...begin, receivedBytes: 5 }).success
    ).toBe(false)
    expect(
      mobileWorkspaceFileSaveBeginResponseSchema.safeParse({ ...begin, nextSequence: 1 }).success
    ).toBe(false)
    expect(
      mobileWorkspaceFileSaveBeginResponseSchema.safeParse({
        ...begin,
        size: 0,
        receivedBytes: 1,
      }).success
    ).toBe(false)
    expect(
      mobileWorkspaceFileSaveChunkResponseSchema.safeParse({
        uploadId,
        size: 4,
        receivedBytes: 0,
        nextSequence: 1,
      }).success
    ).toBe(false)
    expect(
      mobileWorkspaceFileSaveChunkResponseSchema.safeParse({
        uploadId,
        size: 0,
        receivedBytes: 0,
        nextSequence: 0,
      }).success
    ).toBe(false)
    expect(
      mobileWorkspaceFileSaveCommitResponseSchema.safeParse({
        receiptId: randomUUID(),
        resourceId,
        displayPath: 'src/App.kt',
        size: 4,
        revision: 'a'.repeat(64),
        finalHash: 'b'.repeat(64),
      }).success
    ).toBe(false)
  })

  it('projects workspace actions only on an explicitly capable project', () => {
    const withAccess = mobileV2ProjectSchema.parse({
      projectId,
      displayName: 'Workspace',
      executionKind: 'local',
      available: true,
      workspaceCapabilities: ['tree', 'search', 'file.read', 'file.save'],
    })
    const withoutAccess = mobileV2ProjectSchema.parse({
      projectId,
      displayName: 'Workspace',
      executionKind: 'ssh_workspace',
      available: false,
    })
    expect(withAccess.workspaceCapabilities).toEqual(['tree', 'search', 'file.read', 'file.save'])
    expect(withoutAccess.workspaceCapabilities).toBeUndefined()
  })
})
