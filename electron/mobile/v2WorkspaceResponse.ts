import {
  mobileWorkspaceFileReadSchema,
  mobileWorkspaceSearchPageSchema,
  mobileWorkspaceTreePageSchema,
} from '../../src/lib/mobile/v2'
import {
  mobileWorkspaceFileSaveBeginResponseSchema,
  mobileWorkspaceFileSaveCancelResponseSchema,
  mobileWorkspaceFileSaveChunkResponseSchema,
  mobileWorkspaceFileSaveCommitResponseSchema,
} from '../../src/lib/mobile/workspaceSave'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function fields(payload: unknown, names: readonly string[]): Record<string, unknown> {
  if (!isRecord(payload)) return {}
  const source = payload
  const result: Record<string, unknown> = {}
  for (const name of names) {
    const value = source[name]
    if (value !== undefined) result[name] = value
  }
  return result
}

/** Drops every unknown field from workspace responses before they enter an envelope. */
export function projectWorkspaceV2Response(op: string, payload: unknown): unknown | undefined {
  if (op === 'workspace.tree') {
    const parsed = mobileWorkspaceTreePageSchema.safeParse(payload)
    return parsed.success ? parsed.data : { items: [], nextCursor: null }
  }
  if (op === 'workspace.search') {
    const parsed = mobileWorkspaceSearchPageSchema.safeParse(payload)
    return parsed.success ? parsed.data : { items: [], nextCursor: null, truncated: false }
  }
  if (op === 'workspace.file.read') {
    const parsed = mobileWorkspaceFileReadSchema.safeParse(payload)
    return parsed.success ? parsed.data : null
  }
  if (op === 'workspace.file.save.begin') {
    const parsed = mobileWorkspaceFileSaveBeginResponseSchema.safeParse(
      fields(payload, [
        'uploadId',
        'resourceId',
        'displayPath',
        'size',
        'baseHash',
        'finalHash',
        'receivedBytes',
        'nextSequence',
      ])
    )
    return parsed.success ? parsed.data : null
  }
  if (op === 'workspace.file.save.chunk') {
    const parsed = mobileWorkspaceFileSaveChunkResponseSchema.safeParse(
      fields(payload, ['uploadId', 'receivedBytes', 'size', 'nextSequence'])
    )
    return parsed.success ? parsed.data : null
  }
  if (op === 'workspace.file.save.commit') {
    const parsed = mobileWorkspaceFileSaveCommitResponseSchema.safeParse(
      fields(payload, ['receiptId', 'resourceId', 'displayPath', 'size', 'revision', 'finalHash'])
    )
    return parsed.success ? parsed.data : null
  }
  if (op === 'workspace.file.save.cancel') {
    const parsed = mobileWorkspaceFileSaveCancelResponseSchema.safeParse(
      fields(payload, ['uploadId', 'cancelled'])
    )
    return parsed.success ? parsed.data : null
  }
  return undefined
}
