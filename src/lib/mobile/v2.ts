import { z } from 'zod'
import { mobileGoalSummarySchema, mobileStatusSchema } from '../mobile'
import { mobileGitCapabilitySchema } from './git'
import { mobileV2RequestPayloadSchema } from './v2Requests'
import {
  mobileActivitySchema,
  mobileAttentionItemSchema,
  mobileAuthoritySchema,
  mobileControlStateSchema,
  mobileLifecycleSchema,
  mobileOperationalReceiptSchema,
  mobileProjectHealthSchema,
  mobileThreadActionContextSchema,
  mobileThreadModeSchema,
  mobileUsageSummarySchema,
} from './v2Types'
import { mobileWorkspaceCapabilitySchema } from './workspace'

export type { MobileGoalSummary } from '../mobile'
export type {
  MobileGitArea,
  MobileGitCapability,
  MobileGitChange,
  MobileGitChangeStatus,
  MobileGitCommitPreview,
  MobileGitCommitPreviewItem,
  MobileGitCommitPreviewRequest,
  MobileGitCommitReceipt,
  MobileGitCommitReceiptRequest,
  MobileGitCommitRequest,
  MobileGitDiff,
  MobileGitMutationOperation,
  MobileGitMutationResult,
  MobileGitPushReceipt,
  MobileGitPushReceiptRequest,
  MobileGitPushRequest,
  MobileGitStatusPage,
} from './git'
export {
  MOBILE_GIT_MAX_COMMIT_CHANGES,
  MOBILE_GIT_MAX_DIFF_BYTES,
  MOBILE_GIT_MAX_MUTATION_CHANGES,
  MOBILE_GIT_STATUS_PAGE_SIZE,
  mobileGitAreaSchema,
  mobileGitCapabilitySchema,
  mobileGitChangeSchema,
  mobileGitChangeStatusSchema,
  mobileGitCommitPreviewItemSchema,
  mobileGitCommitPreviewRequestSchema,
  mobileGitCommitPreviewSchema,
  mobileGitCommitReceiptRequestSchema,
  mobileGitCommitReceiptSchema,
  mobileGitCommitRequestSchema,
  mobileGitDiffSchema,
  mobileGitMutationOperationSchema,
  mobileGitMutationResultSchema,
  mobileGitPushReceiptRequestSchema,
  mobileGitPushReceiptSchema,
  mobileGitPushRequestSchema,
  mobileGitStatusPageSchema,
} from './git'
export type {
  MobileFactoryCandidate,
  MobileFactoryGroup,
  MobileFactoryPage,
  MobileServiceLink,
  MobileServicePage,
} from './services'
export {
  MOBILE_FACTORY_LIMIT,
  MOBILE_SERVICE_LIMIT,
  mobileFactoryCandidateSchema,
  mobileFactoryGroupSchema,
  mobileFactoryPageSchema,
  mobileServiceLinkSchema,
  mobileServicePageSchema,
  mobileServiceStateSchema,
} from './services'
export type { MobileV2RequestPayload } from './v2Requests'
export { mobileV2RequestPayloadSchema } from './v2Requests'
export * from './v2Scopes'
export type {
  MobileAttachmentMime,
  MobileThreadAction,
  MobileThreadActionContext,
  MobileThreadMode,
  MobileV2AttachmentInfo,
} from './v2Types'
export {
  mobileAttachmentMimeSchema,
  mobileThreadActionContextSchema,
  mobileThreadActionSchema,
  mobileThreadModeSchema,
  mobileV2AttachmentInfoSchema,
} from './v2Types'
export type {
  MobileWorkspaceCapability,
  MobileWorkspaceFileRead,
  MobileWorkspaceResource,
  MobileWorkspaceSearchPage,
  MobileWorkspaceSearchResult,
  MobileWorkspaceTreePage,
} from './workspace'
export {
  MOBILE_WORKSPACE_MAX_FILE_BYTES,
  MOBILE_WORKSPACE_MAX_READ_BYTES,
  MOBILE_WORKSPACE_SEARCH_PAGE_SIZE,
  MOBILE_WORKSPACE_TREE_PAGE_SIZE,
  mobileWorkspaceCapabilitySchema,
  mobileWorkspaceFileReadSchema,
  mobileWorkspaceResourceSchema,
  mobileWorkspaceSearchPageSchema,
  mobileWorkspaceTreePageSchema,
} from './workspace'
export type {
  MobileWorkspaceFileSaveBegin,
  MobileWorkspaceFileSaveBeginResponse,
  MobileWorkspaceFileSaveCancel,
  MobileWorkspaceFileSaveChunk,
  MobileWorkspaceFileSaveChunkResponse,
  MobileWorkspaceFileSaveCommit,
  MobileWorkspaceFileSaveCommitResponse,
} from './workspaceSave'
export {
  MOBILE_WORKSPACE_MAX_UPLOAD_CHUNK_BYTES,
  MOBILE_WORKSPACE_MAX_UPLOAD_CHUNKS,
  mobileWorkspaceFileSaveBeginResponseSchema,
  mobileWorkspaceFileSaveBeginSchema,
  mobileWorkspaceFileSaveCancelResponseSchema,
  mobileWorkspaceFileSaveCancelSchema,
  mobileWorkspaceFileSaveChunkResponseSchema,
  mobileWorkspaceFileSaveChunkSchema,
  mobileWorkspaceFileSaveCommitResponseSchema,
  mobileWorkspaceFileSaveCommitSchema,
} from './workspaceSave'
export { mobileGoalSummarySchema }

/** Canonical protocol-v2 boundary. Keep this module free of Electron/Pi types. */
export const MOBILE_V2 = 2 as const
export const mobileV2QrSchema = z.object({
  type: z.literal('openpi-mobile-pair'),
  version: z.literal(MOBILE_V2),
  hostId: z.string().min(16).max(128),
  endpoint: z.string().url(),
  ticket: z.string().min(32).max(256),
  expiresAt: z.string().datetime(),
})
export type MobileV2Qr = z.infer<typeof mobileV2QrSchema>

export const mobileCapabilitySchema = z.enum([
  'threads:read',
  'threads:create',
  'threads:manage',
  'threads:modes',
  'threads:side',
  'threads:prompt',
  'threads:queue',
  'threads:steer',
  'threads:abort',
  'runs:read',
  'runs:input',
  'runs:pause',
  'runs:resume',
  'review:read',
  'review:comment',
  'attachments:upload',
  'resources:read',
  'models:select',
  'attention:read',
  'usage:read',
  'operations:read',
  'approvals:resolve',
  'control:pause',
])
export type MobileCapability = z.infer<typeof mobileCapabilitySchema>

export const mobileV2ProjectSchema = z.object({
  projectId: z.string().uuid(),
  displayName: z.string().min(1).max(256),
  executionKind: z.enum(['local', 'ssh_workspace', 'persistent_runner', 'unavailable']),
  available: z.boolean(),
  canCreate: z.boolean().optional(),
  canCreateWorktree: z.boolean().optional(),
  lastActivityAt: z.string().datetime().nullable().optional(),
  branch: z.string().max(256).nullable().optional(),
  dirtyState: z.enum(['clean', 'modified', 'unknown']).optional(),
  activeSessionCount: z.number().int().nonnegative().max(999).optional(),
  attentionCount: z.number().int().nonnegative().max(999).optional(),
  createIntents: z
    .array(z.enum(['ask', 'plan', 'run']))
    .max(3)
    .optional(),
  workspaceCapabilities: z.array(mobileWorkspaceCapabilitySchema).max(4).optional(),
  gitCapabilities: z.array(mobileGitCapabilitySchema).max(6).optional(),
})
export type MobileV2Project = z.infer<typeof mobileV2ProjectSchema>

export const mobileV2ThreadSchema = z.object({
  threadId: z.string().uuid(),
  projectId: z.string().uuid(),
  title: z.string().max(256),
  mode: mobileThreadModeSchema,
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  pinned: z.boolean(),
  archived: z.boolean(),
  publicStatus: z.enum(['working', 'needs_input', 'ready_to_review', 'could_not_finish']),
  capabilities: z.array(mobileCapabilitySchema).max(64),
  lifecycle: mobileLifecycleSchema.optional(),
  activity: mobileActivitySchema.nullable().optional(),
  reviewSummary: z
    .object({
      files: z.number().int().nonnegative(),
      addedLines: z.number().int().nonnegative(),
      removedLines: z.number().int().nonnegative(),
    })
    .nullable()
    .optional(),
  actionContext: mobileThreadActionContextSchema.optional(),
})
export type MobileV2Thread = z.infer<typeof mobileV2ThreadSchema>

export const mobileV2OperationSchema = z.object({
  operationId: z.string().uuid(),
  kind: z.literal('thread.create'),
  state: z.enum(['pending', 'running', 'succeeded', 'failed']),
  message: z.string().max(256),
  threadId: z.string().uuid().optional(),
})

export const mobileV2MessageSchema = z.object({
  messageId: z.string().min(16).max(128),
  role: z.enum(['user', 'assistant', 'system']),
  text: z.string().max(16 * 1024),
  truncated: z.boolean(),
  at: z.string().datetime().nullable(),
})

export const mobileV2ModelSchema = z.object({
  id: z.string().min(1).max(512),
  name: z.string().min(1).max(256),
  provider: z.string().min(1).max(128),
  reasoning: z.boolean(),
  contextWindow: z.number().int().nonnegative().max(10_000_000),
})

export const mobileV2ModelPageSchema = z.object({
  items: z.array(mobileV2ModelSchema).max(200),
  nextCursor: z.number().int().nonnegative().nullable(),
})

export const mobileModelSelectionRequestSchema = z.object({
  provider: z.string().min(1).max(128),
  id: z.string().min(1).max(512),
})

export const mobileModelSelectionReceiptSchema = z.object({
  accepted: z.literal(true),
  kind: z.literal('model_selection'),
  status: z.literal('applied'),
  threadId: z.string().uuid(),
  epoch: z.number().int().nonnegative(),
  revision: z.number().int().nonnegative(),
  requested: mobileModelSelectionRequestSchema,
  applied: mobileV2ModelSchema,
  thinkingLevel: z.enum(['off', 'minimal', 'low', 'medium', 'high', 'xhigh']).nullable(),
  completedAt: z.string().datetime(),
})
export type MobileModelSelectionReceipt = z.infer<typeof mobileModelSelectionReceiptSchema>

export const mobileV2ReviewSummarySchema = z.object({
  files: z.number().int().nonnegative(),
  addedLines: z.number().int().nonnegative(),
  removedLines: z.number().int().nonnegative(),
  items: z
    .array(
      z.object({
        ref: z.string().regex(/^[a-f0-9]{32}$/),
        path: z.string().min(1).max(256),
        status: z.enum(['created', 'modified', 'deleted']),
        addedLines: z.number().int().nonnegative(),
        removedLines: z.number().int().nonnegative(),
      })
    )
    .max(30),
})

export const mobileV2ReviewDiffSchema = z.object({
  ref: z.string().regex(/^[a-f0-9]{32}$/),
  path: z.string().min(1).max(256),
  diff: z.string().max(48 * 1024),
  truncated: z.boolean(),
  diffHash: z.string().regex(/^[a-f0-9]{64}$/),
})

export const mobileV2SnapshotSchema = z.object({
  threadId: z.string().uuid(),
  epoch: z.number().int().nonnegative(),
  revision: z.number().int().nonnegative(),
  mode: mobileThreadModeSchema,
  messages: z.array(mobileV2MessageSchema).max(30),
  queueCounts: z.object({
    steering: z.number().int().nonnegative(),
    followUp: z.number().int().nonnegative(),
  }),
  publicStatus: mobileStatusSchema,
  lifecycle: mobileLifecycleSchema.default('completed'),
  pendingInput: z
    .object({
      kind: z.string().max(64),
      prompt: z.string().max(1024),
      expectedRunStateVersion: z.number().int().nonnegative().optional(),
    })
    .optional(),
  goalSummary: mobileGoalSummarySchema.nullable(),
  attentionSummary: z.string().max(1024).nullable(),
  reviewSummary: mobileV2ReviewSummarySchema.optional(),
  capabilities: z.array(mobileCapabilitySchema).max(64),
  activity: z.array(mobileActivitySchema).max(20).default([]),
  authority: mobileAuthoritySchema.default('desktop_policy'),
  currentModel: mobileV2ModelSchema.nullable().optional(),
  thinkingLevel: z.enum(['off', 'minimal', 'low', 'medium', 'high', 'xhigh']).nullable().optional(),
  cursor: z.number().int().nonnegative(),
})
export type MobileV2Snapshot = z.infer<typeof mobileV2SnapshotSchema>

export const mobileV2HostOverviewSchema = z.object({
  generatedAt: z.string().datetime(),
  active: z.array(mobileV2ThreadSchema).max(30),
  recent: z.array(mobileV2ThreadSchema).max(30),
  attentionCount: z.number().int().nonnegative().max(999).optional(),
  usageSummary: mobileUsageSummarySchema.optional(),
  controlState: mobileControlStateSchema.optional(),
})
export type MobileV2HostOverview = z.infer<typeof mobileV2HostOverviewSchema>

export const mobileOperationalOverviewSchema = z.object({
  generatedAt: z.string().datetime(),
  revision: z.number().int().nonnegative(),
  needsAttention: z.array(mobileAttentionItemSchema).max(50),
  working: z.array(mobileV2ThreadSchema).max(50),
  readyForReview: z.array(mobileV2ThreadSchema).max(50),
  recent: z.array(mobileV2ThreadSchema).max(50),
  projects: z.array(mobileProjectHealthSchema).max(50),
  handoff: z.object({
    state: z.enum(['live', 'recovering', 'stale', 'requires_repair']),
    reason: z.string().max(256),
    updatedAt: z.string().datetime(),
  }),
  receipts: z.array(mobileOperationalReceiptSchema).max(20),
})
export type MobileOperationalOverview = z.infer<typeof mobileOperationalOverviewSchema>

export type { MobileAttentionPage, MobileControlState, MobileUsageSummary } from './v2Types'
export {
  mobileAttentionPageSchema,
  mobileControlStateSchema,
  mobileOperationalReceiptSchema,
  mobileProjectHealthSchema,
  mobileUsageSummarySchema,
} from './v2Types'

export const mobileV2SearchResultSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('project'), project: mobileV2ProjectSchema }),
  z.object({
    kind: z.literal('thread'),
    projectName: z.string().min(1).max(256),
    thread: mobileV2ThreadSchema,
  }),
])
export const mobileV2SearchPageSchema = z.object({
  items: z.array(mobileV2SearchResultSchema).max(25),
  nextCursor: z.number().int().nonnegative().nullable(),
})

const requestBase = z.object({
  protocolVersion: z.literal(MOBILE_V2),
  kind: z.literal('request'),
  requestId: z.string().uuid(),
  threadId: z.string().uuid().optional(),
  expectedEpoch: z.number().int().nonnegative().optional(),
  expectedRevision: z.number().int().nonnegative().optional(),
  payload: z.unknown(),
})

export const mobileV2RequestSchema = requestBase
  .extend({ payload: mobileV2RequestPayloadSchema })
  .superRefine((value, ctx) => {
    const scoped =
      (value.payload.op.startsWith('thread.') && value.payload.op !== 'thread.create') ||
      value.payload.op === 'run.answer_input' ||
      value.payload.op === 'goal.answer_input' ||
      value.payload.op.startsWith('goal.') ||
      value.payload.op.startsWith('side.') ||
      value.payload.op === 'models.list' ||
      value.payload.op === 'model.select' ||
      value.payload.op === 'thinking.select' ||
      value.payload.op === 'review.diff' ||
      value.payload.op === 'review.comment'
    if (scoped && !value.threadId)
      ctx.addIssue({ code: 'custom', path: ['threadId'], message: 'threadId is required' })
  })
export type MobileV2Request = z.infer<typeof mobileV2RequestSchema>

export const mobileV2ErrorCodeSchema = z.enum([
  'unsupported_version',
  'unauthorized',
  'revoked',
  'scope_denied',
  'invalid_request',
  'payload_too_large',
  'stale_thread',
  'stale_run',
  'thread_unavailable',
  'worker_capacity',
  'desktop_approval_required',
  'rate_limited',
  'origin_unavailable',
  'project_unavailable',
  'resource_unavailable',
  'resource_forbidden',
  'binary_file',
  'file_too_large',
  'stale_file',
  'stale_git',
  'search_cancelled',
  'request_in_progress',
  'request_outcome_unknown',
  'internal_unavailable',
])

export const mobileV2EnvelopeSchema = z.object({
  protocolVersion: z.literal(MOBILE_V2),
  kind: z.enum(['response', 'event', 'snapshot', 'error']),
  requestId: z.string().uuid().optional(),
  serverInstanceId: z.string().uuid(),
  sequence: z.number().int().nonnegative().optional(),
  cursor: z.number().int().nonnegative().optional(),
  threadId: z.string().uuid().optional(),
  epoch: z.number().int().nonnegative().optional(),
  revision: z.number().int().nonnegative().optional(),
  requiredScope: z.string().max(128).optional(),
  payload: z.unknown(),
})
