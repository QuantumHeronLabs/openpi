import { z } from 'zod'
import { MOBILE_WORKSPACE_MAX_FILE_BYTES, mobileWorkspaceDisplayPathSchema } from './workspace'

export const MOBILE_WORKSPACE_MAX_UPLOAD_CHUNK_BYTES = 32 * 1024
export const MOBILE_WORKSPACE_MAX_UPLOAD_CHUNKS = 1024

const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/u)
const opaqueIdSchema = z.string().uuid()
const base64Alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

/** Returns the decoded byte length only for canonical padded base64 input. */
export function canonicalBase64ByteLength(value: string): number | null {
  if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/u.test(value)) return null
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0
  if (padding === 2 && (base64Alphabet.indexOf(value.at(-3) ?? '') & 15) !== 0) return null
  if (padding === 1 && (base64Alphabet.indexOf(value.at(-2) ?? '') & 3) !== 0) return null
  return (value.length / 4) * 3 - padding
}

export const mobileWorkspaceChunkDataSchema = z
  .string()
  .min(4)
  .max(Math.ceil((MOBILE_WORKSPACE_MAX_UPLOAD_CHUNK_BYTES * 4) / 3) + 4)
  .superRefine((value, context) => {
    const length = canonicalBase64ByteLength(value)
    if (length === null || length === 0 || length > MOBILE_WORKSPACE_MAX_UPLOAD_CHUNK_BYTES)
      context.addIssue({ code: z.ZodIssueCode.custom, message: 'Chunk must be canonical base64.' })
  })

export const mobileWorkspaceFileSaveBeginSchema = z
  .object({
    op: z.literal('workspace.file.save.begin'),
    projectId: opaqueIdSchema,
    resourceId: opaqueIdSchema,
    baseHash: sha256Schema,
    finalHash: sha256Schema,
    byteCount: z.number().int().nonnegative().max(MOBILE_WORKSPACE_MAX_FILE_BYTES),
  })
  .strict()

export const mobileWorkspaceFileSaveChunkSchema = z
  .object({
    op: z.literal('workspace.file.save.chunk'),
    uploadId: opaqueIdSchema,
    sequence: z
      .number()
      .int()
      .nonnegative()
      .max(MOBILE_WORKSPACE_MAX_UPLOAD_CHUNKS - 1),
    data: mobileWorkspaceChunkDataSchema,
  })
  .strict()

export const mobileWorkspaceFileSaveCommitSchema = z
  .object({ op: z.literal('workspace.file.save.commit'), uploadId: opaqueIdSchema })
  .strict()

export const mobileWorkspaceFileSaveCancelSchema = z
  .object({ op: z.literal('workspace.file.save.cancel'), uploadId: opaqueIdSchema })
  .strict()

export const mobileWorkspaceSaveRequestPayloadSchemas = [
  mobileWorkspaceFileSaveBeginSchema,
  mobileWorkspaceFileSaveChunkSchema,
  mobileWorkspaceFileSaveCommitSchema,
  mobileWorkspaceFileSaveCancelSchema,
] as const

export type MobileWorkspaceFileSaveBegin = z.infer<typeof mobileWorkspaceFileSaveBeginSchema>
export type MobileWorkspaceFileSaveChunk = z.infer<typeof mobileWorkspaceFileSaveChunkSchema>
export type MobileWorkspaceFileSaveCommit = z.infer<typeof mobileWorkspaceFileSaveCommitSchema>
export type MobileWorkspaceFileSaveCancel = z.infer<typeof mobileWorkspaceFileSaveCancelSchema>

const saveProgressFields = {
  receivedBytes: z.number().int().nonnegative().max(MOBILE_WORKSPACE_MAX_FILE_BYTES),
  size: z.number().int().nonnegative().max(MOBILE_WORKSPACE_MAX_FILE_BYTES),
  nextSequence: z.number().int().nonnegative().max(MOBILE_WORKSPACE_MAX_UPLOAD_CHUNKS),
} as const

interface SaveProgress {
  receivedBytes: number
  size: number
  nextSequence: number
}

function validateSaveProgress(
  value: SaveProgress,
  context: z.RefinementCtx,
  requireChunk: boolean
): void {
  if (value.receivedBytes > value.size)
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Received bytes exceed the upload size.',
    })
  if (value.size === 0 && (value.receivedBytes !== 0 || value.nextSequence !== 0))
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Empty uploads have no chunks.' })
  if (value.receivedBytes === 0 && value.nextSequence !== 0)
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Empty progress has no sequence.' })
  if (value.receivedBytes > 0 && value.nextSequence === 0)
    context.addIssue({ code: z.ZodIssueCode.custom, message: 'Received data requires a sequence.' })
  if (requireChunk && value.size === 0)
    context.addIssue({
      code: z.ZodIssueCode.custom,
      message: 'Chunk responses require a nonempty upload.',
    })
}

export const mobileWorkspaceFileSaveBeginResponseSchema = z
  .object({
    uploadId: opaqueIdSchema,
    resourceId: opaqueIdSchema,
    displayPath: mobileWorkspaceDisplayPathSchema,
    size: saveProgressFields.size,
    baseHash: sha256Schema,
    finalHash: sha256Schema,
    receivedBytes: saveProgressFields.receivedBytes,
    nextSequence: saveProgressFields.nextSequence,
  })
  .strict()
  .superRefine((value, context) => validateSaveProgress(value, context, false))

export const mobileWorkspaceFileSaveChunkResponseSchema = z
  .object({
    uploadId: opaqueIdSchema,
    ...saveProgressFields,
  })
  .strict()
  .superRefine((value, context) => validateSaveProgress(value, context, true))

export const mobileWorkspaceFileSaveCommitResponseSchema = z
  .object({
    receiptId: opaqueIdSchema,
    resourceId: opaqueIdSchema,
    displayPath: mobileWorkspaceDisplayPathSchema,
    size: z.number().int().nonnegative().max(MOBILE_WORKSPACE_MAX_FILE_BYTES),
    revision: sha256Schema,
    finalHash: sha256Schema,
  })
  .strict()
  .superRefine((value, context) => {
    if (value.revision !== value.finalHash)
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Revision must match the final hash.',
      })
  })

export const mobileWorkspaceFileSaveCancelResponseSchema = z
  .object({ uploadId: opaqueIdSchema, cancelled: z.literal(true) })
  .strict()

export type MobileWorkspaceFileSaveBeginResponse = z.infer<
  typeof mobileWorkspaceFileSaveBeginResponseSchema
>
export type MobileWorkspaceFileSaveChunkResponse = z.infer<
  typeof mobileWorkspaceFileSaveChunkResponseSchema
>
export type MobileWorkspaceFileSaveCommitResponse = z.infer<
  typeof mobileWorkspaceFileSaveCommitResponseSchema
>
