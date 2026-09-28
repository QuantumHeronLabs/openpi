import { z } from 'zod'
import { mobileWorkspaceDisplayPathSchema } from './workspace'

export const MOBILE_GIT_STATUS_PAGE_SIZE = 100
export const MOBILE_GIT_MAX_DIFF_BYTES = 48 * 1024
export const MOBILE_GIT_MAX_MUTATION_CHANGES = 25
export const MOBILE_GIT_MAX_COMMIT_CHANGES = 100

const sha256Schema = z.string().regex(/^[a-f0-9]{64}$/)
const opaqueIdSchema = z.string().uuid()

function exceedsDiffLimit(value: string): boolean {
  return new TextEncoder().encode(value).byteLength > MOBILE_GIT_MAX_DIFF_BYTES
}

export const mobileGitCapabilitySchema = z.enum([
  'status',
  'diff',
  'stage',
  'unstage',
  'commit',
  'push',
])
export type MobileGitCapability = z.infer<typeof mobileGitCapabilitySchema>

export const mobileGitAreaSchema = z.enum(['staged', 'unstaged'])
export type MobileGitArea = z.infer<typeof mobileGitAreaSchema>

export const mobileGitChangeStatusSchema = z.enum(['A', 'M', 'D', 'R', 'U', '?'])
export type MobileGitChangeStatus = z.infer<typeof mobileGitChangeStatusSchema>

export const mobileGitChangeSchema = z
  .object({
    changeId: opaqueIdSchema,
    displayPath: mobileWorkspaceDisplayPathSchema,
    status: mobileGitChangeStatusSchema,
    area: mobileGitAreaSchema,
    addedLines: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    removedLines: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    diffAvailable: z.boolean(),
  })
  .strict()
export type MobileGitChange = z.infer<typeof mobileGitChangeSchema>

export const mobileGitStatusPageSchema = z
  .object({
    branch: z.string().min(1).max(256),
    isDetached: z.boolean(),
    area: mobileGitAreaSchema,
    statusRevision: sha256Schema,
    items: z.array(mobileGitChangeSchema).max(MOBILE_GIT_STATUS_PAGE_SIZE),
    nextCursor: opaqueIdSchema.nullable(),
    truncated: z.boolean(),
  })
  .strict()
export type MobileGitStatusPage = z.infer<typeof mobileGitStatusPageSchema>

export const mobileGitDiffSchema = z
  .object({
    changeId: opaqueIdSchema,
    displayPath: mobileWorkspaceDisplayPathSchema,
    area: mobileGitAreaSchema,
    statusRevision: sha256Schema,
    diff: z.string().superRefine((value, context) => {
      if (exceedsDiffLimit(value))
        context.addIssue({ code: z.ZodIssueCode.custom, message: 'Diff exceeds the mobile limit.' })
    }),
    truncated: z.boolean(),
    diffHash: sha256Schema,
  })
  .strict()
export type MobileGitDiff = z.infer<typeof mobileGitDiffSchema>

export const mobileGitMutationOperationSchema = z.enum(['stage', 'unstage'])
export type MobileGitMutationOperation = z.infer<typeof mobileGitMutationOperationSchema>

const mobileGitMutationChangeIdsSchema = z
  .array(opaqueIdSchema)
  .min(1)
  .max(MOBILE_GIT_MAX_MUTATION_CHANGES)
  .superRefine((changeIds, context) => {
    if (new Set(changeIds).size !== changeIds.length)
      context.addIssue({ code: z.ZodIssueCode.custom, message: 'Change IDs must be unique.' })
  })

/** A completed exact-ID index mutation. Paths and Git command output never cross this boundary. */
export const mobileGitMutationResultSchema = z
  .object({
    projectId: opaqueIdSchema,
    operation: mobileGitMutationOperationSchema,
    changeIds: mobileGitMutationChangeIdsSchema,
    statusRevision: sha256Schema,
  })
  .strict()
export type MobileGitMutationResult = z.infer<typeof mobileGitMutationResultSchema>

const mobileGitCommitChangeIdsSchema = z
  .array(opaqueIdSchema)
  .min(1)
  .max(MOBILE_GIT_MAX_COMMIT_CHANGES)
  .superRefine((changeIds, context) => {
    if (new Set(changeIds).size !== changeIds.length)
      context.addIssue({ code: z.ZodIssueCode.custom, message: 'Change IDs must be unique.' })
  })

export const mobileGitCommitPreviewItemSchema = z
  .object({
    changeId: opaqueIdSchema,
    displayPath: mobileWorkspaceDisplayPathSchema,
  })
  .strict()
export type MobileGitCommitPreviewItem = z.infer<typeof mobileGitCommitPreviewItemSchema>

/** Exact staged set shown to Android before it requests a signed commit approval. */
export const mobileGitCommitPreviewSchema = z
  .object({
    projectId: opaqueIdSchema,
    branch: z.string().min(1).max(256),
    isDetached: z.boolean(),
    statusRevision: sha256Schema,
    stagedSetDigest: sha256Schema,
    items: z.array(mobileGitCommitPreviewItemSchema).min(1).max(MOBILE_GIT_MAX_COMMIT_CHANGES),
  })
  .strict()
export type MobileGitCommitPreview = z.infer<typeof mobileGitCommitPreviewSchema>

/** Durable, sanitized commit state. Android recovers by receipt ID rather than replaying a commit. */
export const mobileGitCommitReceiptSchema = z.discriminatedUnion('state', [
  z
    .object({
      state: z.literal('awaiting_approval'),
      receiptId: opaqueIdSchema,
      projectId: opaqueIdSchema,
      approvalId: opaqueIdSchema,
      expiresAt: z.string().datetime(),
    })
    .strict(),
  z
    .object({
      state: z.literal('completed'),
      receiptId: opaqueIdSchema,
      projectId: opaqueIdSchema,
      statusRevision: sha256Schema,
      committedAt: z.string().datetime(),
    })
    .strict(),
  z
    .object({
      state: z.literal('denied'),
      receiptId: opaqueIdSchema,
      projectId: opaqueIdSchema,
    })
    .strict(),
  z
    .object({
      state: z.literal('unknown'),
      receiptId: opaqueIdSchema,
      projectId: opaqueIdSchema,
    })
    .strict(),
])
export type MobileGitCommitReceipt = z.infer<typeof mobileGitCommitReceiptSchema>

/** Durable state for an approval-bound fixed-upstream push. */
export const mobileGitPushReceiptSchema = z.discriminatedUnion('state', [
  z
    .object({
      state: z.literal('awaiting_approval'),
      receiptId: opaqueIdSchema,
      projectId: opaqueIdSchema,
      branch: z.string().min(1).max(256),
      commitId: z.string().regex(/^[a-f0-9]{40,64}$/),
      approvalId: opaqueIdSchema,
      expiresAt: z.string().datetime(),
    })
    .strict(),
  z
    .object({
      state: z.literal('completed'),
      receiptId: opaqueIdSchema,
      projectId: opaqueIdSchema,
      branch: z.string().min(1).max(256),
      commitId: z.string().regex(/^[a-f0-9]{40,64}$/),
      pushedAt: z.string().datetime(),
    })
    .strict(),
  z
    .object({
      state: z.literal('rejected'),
      receiptId: opaqueIdSchema,
      projectId: opaqueIdSchema,
      branch: z.string().min(1).max(256),
      commitId: z.string().regex(/^[a-f0-9]{40,64}$/),
    })
    .strict(),
  z
    .object({ state: z.literal('denied'), receiptId: opaqueIdSchema, projectId: opaqueIdSchema })
    .strict(),
  z
    .object({ state: z.literal('unknown'), receiptId: opaqueIdSchema, projectId: opaqueIdSchema })
    .strict(),
])
export type MobileGitPushReceipt = z.infer<typeof mobileGitPushReceiptSchema>

export const mobileGitCommitPreviewRequestSchema = z
  .object({
    op: z.literal('git.commit.preview'),
    projectId: opaqueIdSchema,
    expectedStatusRevision: sha256Schema.optional(),
  })
  .strict()
export type MobileGitCommitPreviewRequest = z.infer<typeof mobileGitCommitPreviewRequestSchema>

export const mobileGitCommitRequestSchema = z
  .object({
    op: z.literal('git.commit'),
    projectId: opaqueIdSchema,
    changeIds: mobileGitCommitChangeIdsSchema,
    expectedStatusRevision: sha256Schema,
    expectedStagedSetDigest: sha256Schema,
    message: z.string().min(1).max(4096),
  })
  .strict()
export type MobileGitCommitRequest = z.infer<typeof mobileGitCommitRequestSchema>

export const mobileGitCommitReceiptRequestSchema = z
  .object({
    op: z.literal('git.commit.receipt'),
    projectId: opaqueIdSchema,
    receiptId: opaqueIdSchema,
  })
  .strict()
export type MobileGitCommitReceiptRequest = z.infer<typeof mobileGitCommitReceiptRequestSchema>

export const mobileGitPushRequestSchema = z
  .object({
    op: z.literal('git.push'),
    projectId: opaqueIdSchema,
    expectedStatusRevision: sha256Schema,
  })
  .strict()
export type MobileGitPushRequest = z.infer<typeof mobileGitPushRequestSchema>

export const mobileGitPushReceiptRequestSchema = z
  .object({
    op: z.literal('git.push.receipt'),
    projectId: opaqueIdSchema,
    receiptId: opaqueIdSchema,
  })
  .strict()
export type MobileGitPushReceiptRequest = z.infer<typeof mobileGitPushReceiptRequestSchema>

export const mobileGitRequestPayloadSchemas = [
  z
    .object({
      op: z.literal('git.status'),
      projectId: opaqueIdSchema,
      area: mobileGitAreaSchema,
      cursor: opaqueIdSchema.optional(),
      expectedStatusRevision: sha256Schema.optional(),
    })
    .strict(),
  z
    .object({
      op: z.literal('git.diff'),
      projectId: opaqueIdSchema,
      changeId: opaqueIdSchema,
      expectedStatusRevision: sha256Schema,
    })
    .strict(),
  z
    .object({
      op: z.literal('git.stage'),
      projectId: opaqueIdSchema,
      changeIds: mobileGitMutationChangeIdsSchema,
      expectedStatusRevision: sha256Schema,
    })
    .strict(),
  z
    .object({
      op: z.literal('git.unstage'),
      projectId: opaqueIdSchema,
      changeIds: mobileGitMutationChangeIdsSchema,
      expectedStatusRevision: sha256Schema,
    })
    .strict(),
  mobileGitCommitPreviewRequestSchema,
  mobileGitCommitRequestSchema,
  mobileGitCommitReceiptRequestSchema,
  mobileGitPushRequestSchema,
  mobileGitPushReceiptRequestSchema,
] as const
