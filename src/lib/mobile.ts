import { z } from 'zod'
import {
  mobileActivitySchema,
  mobileAuthoritySchema,
  mobileLifecycleSchema,
  mobileThreadActionContextSchema,
} from './mobile/v2Types'

export type { MobileActivity, MobileAuthority, MobileLifecycle } from './mobile/v2Types'

export const MOBILE_PROTOCOL_VERSION = 1
export const MOBILE_MAX_FRAME_BYTES = 64 * 1024
export const MOBILE_MAX_TEXT_BYTES = 16 * 1024

export const mobileStatusSchema = z.enum([
  'working',
  'needs_input',
  'ready_to_review',
  'could_not_finish',
])
export type MobileStatus = z.infer<typeof mobileStatusSchema>

export const mobileThreadModeSchema = z.enum(['ask', 'plan', 'goal', 'side'])
export type MobileThreadMode = z.infer<typeof mobileThreadModeSchema>

export const mobileCheckoutSchema = z.enum(['current', 'worktree'])
export type MobileCheckout = z.infer<typeof mobileCheckoutSchema>

export const mobileOperationStateSchema = z.enum(['pending', 'running', 'succeeded', 'failed'])
export type MobileOperationState = z.infer<typeof mobileOperationStateSchema>

export const mobileOperationSchema = z.object({
  operationId: z.string().uuid(),
  kind: z.literal('thread.create'),
  state: mobileOperationStateSchema,
  message: z.string().max(256),
  threadId: z.string().min(16).max(128).optional(),
})
export type MobileOperation = z.infer<typeof mobileOperationSchema>

export const mobileCapabilitiesSchema = z.object({
  canPrompt: z.boolean(),
  canSteer: z.boolean(),
  canFollowUp: z.boolean(),
  canAbort: z.boolean(),
  canAnswerInput: z.boolean(),
  canReview: z.boolean().default(false),
  canReviewComment: z.boolean().optional(),
  canManage: z.boolean().optional(),
  canCreate: z.boolean().optional(),
  canSetMode: z.boolean().optional(),
  canGoalStart: z.boolean().optional(),
  canGoalPause: z.boolean().optional(),
  canGoalResume: z.boolean().optional(),
  canGoalRequestChanges: z.boolean().optional(),
  canSideCreate: z.boolean().optional(),
  canSideSendToParent: z.boolean().optional(),
  canUploadAttachments: z.boolean().optional(),
})
export type MobileCapabilities = z.infer<typeof mobileCapabilitiesSchema>

export const mobileGoalSummarySchema = z.object({
  lifecycle: z.enum([
    'starting',
    'active',
    'continuation_queued',
    'waiting',
    'pausing',
    'paused',
    'reconnecting',
    'terminal',
  ]),
  phase: z.enum(['planning', 'executing', 'verifying', 'finalizing']).nullable(),
  reviewState: z.enum(['not_applicable', 'ready', 'accepted', 'changes_requested']),
  stateVersion: z.number().int().nonnegative(),
  summary: z.string().max(2048).nullable(),
  waitingReason: z
    .enum([
      'user_input',
      'approval',
      'checkout_busy',
      'connection_lost',
      'runner_unconfirmed',
      'rate_limited',
      'stalled',
      'continuation_budget_exhausted',
    ])
    .nullable(),
  pendingInput: z.object({ kind: z.string().max(64), prompt: z.string().max(1024) }).nullable(),
})
export type MobileGoalSummary = z.infer<typeof mobileGoalSummarySchema>

export const mobileProjectSchema = z.object({
  projectId: z.string().min(16).max(128),
  displayName: z.string().min(1).max(256),
  executionKind: z.enum(['local', 'ssh_workspace', 'persistent_runner', 'unavailable']).optional(),
  available: z.boolean().optional(),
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
})
export type MobileProject = z.infer<typeof mobileProjectSchema>

export const mobileThreadSchema = z.object({
  threadId: z.string().min(16).max(128),
  projectId: z.string().min(16).max(128),
  title: z.string().max(256),
  updatedAt: z.string().datetime(),
  publicStatus: mobileStatusSchema,
  capabilities: mobileCapabilitiesSchema,
  pinned: z.boolean().default(false),
  archived: z.boolean().default(false),
  mode: mobileThreadModeSchema.default('ask'),
  lifecycle: z
    .enum([
      'idle',
      'queued',
      'planning',
      'running',
      'waiting_input',
      'waiting_approval',
      'blocked',
      'ready_for_review',
      'completed',
      'failed',
      'cancelled',
    ])
    .optional(),
  activity: z
    .object({
      kind: z.enum([
        'workspace_read',
        'workspace_edit',
        'verification',
        'delegation',
        'compaction',
        'retry',
        'approval',
        'input',
      ]),
      state: z.enum(['running', 'succeeded', 'failed']),
      count: z.number().int().nonnegative().max(999),
      at: z.string().datetime(),
    })
    .nullable()
    .optional(),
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
export type MobileThread = z.infer<typeof mobileThreadSchema>

export const mobileMessageSchema = z.object({
  role: z.enum(['user', 'assistant', 'system']),
  text: z.string().max(MOBILE_MAX_TEXT_BYTES),
  truncated: z.boolean(),
  at: z.string().datetime().nullable(),
})
export type MobileMessage = z.infer<typeof mobileMessageSchema>

export const mobileReviewSummarySchema = z.object({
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
    .max(30)
    .default([]),
})
export type MobileReviewSummary = z.infer<typeof mobileReviewSummarySchema>

export const mobileReviewDiffSchema = z.object({
  ref: z.string().regex(/^[a-f0-9]{32}$/),
  path: z.string().min(1).max(256),
  diff: z.string().max(48 * 1024),
  truncated: z.boolean(),
  // Optional on the v1 compatibility surface; v2 requires this hash for
  // mutation-bound review comments.
  diffHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
})
export type MobileReviewDiff = z.infer<typeof mobileReviewDiffSchema>

export const mobileModelSchema = z.object({
  id: z.string().min(1).max(512),
  name: z.string().min(1).max(256),
  provider: z.string().min(1).max(128),
  reasoning: z.boolean(),
  contextWindow: z.number().int().nonnegative().max(10_000_000),
})
export type MobileModel = z.infer<typeof mobileModelSchema>

export const mobileSnapshotSchema = z.object({
  threadId: z.string().min(16).max(128),
  epoch: z.number().int().nonnegative(),
  revision: z.number().int().nonnegative(),
  messages: z.array(mobileMessageSchema).max(30),
  queues: z.object({
    steering: z.number().int().nonnegative(),
    followUp: z.number().int().nonnegative(),
  }),
  publicStatus: mobileStatusSchema,
  mode: mobileThreadModeSchema.default('ask'),
  capabilities: mobileCapabilitiesSchema,
  pendingInput: z
    .object({
      kind: z.string().max(64),
      prompt: z.string().max(1024),
      expectedRunStateVersion: z.number().int().nonnegative().optional(),
    })
    .optional(),
  reviewSummary: mobileReviewSummarySchema.optional(),
  goalSummary: mobileGoalSummarySchema.nullable().optional(),
  cursor: z.number().int().nonnegative(),
  lifecycle: mobileLifecycleSchema.optional(),
  activity: z.array(mobileActivitySchema).max(20).optional(),
  authority: mobileAuthoritySchema.optional(),
  currentModel: mobileModelSchema.nullable().optional(),
  thinkingLevel: z.enum(['off', 'minimal', 'low', 'medium', 'high', 'xhigh']).nullable().optional(),
})
export type MobileSnapshot = z.infer<typeof mobileSnapshotSchema>

const requestBaseSchema = z.object({
  protocolVersion: z.literal(MOBILE_PROTOCOL_VERSION),
  kind: z.literal('request'),
  requestId: z.string().uuid(),
  threadId: z.string().min(16).max(128).optional(),
  expectedEpoch: z.number().int().nonnegative().optional(),
  expectedRevision: z.number().int().nonnegative().optional(),
  payload: z.unknown(),
})

const requestPayloadSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('sync'), cursor: z.number().int().nonnegative().optional() }),
  z.object({ op: z.literal('projects.list'), cursor: z.number().int().nonnegative().optional() }),
  z.object({
    op: z.literal('threads.list'),
    projectId: z.string().min(16).max(128),
    cursor: z.number().int().nonnegative().optional(),
  }),
  z.object({ op: z.literal('thread.open'), threadId: z.string().min(16).max(128) }),
  z.object({
    op: z.literal('thread.prompt'),
    text: z.string().min(1).max(MOBILE_MAX_TEXT_BYTES),
    attachmentIds: z.array(z.string().uuid()).max(4).optional(),
  }),
  z.object({
    op: z.literal('thread.follow_up'),
    text: z.string().min(1).max(MOBILE_MAX_TEXT_BYTES),
    attachmentIds: z.array(z.string().uuid()).max(4).optional(),
  }),
  z.object({
    op: z.literal('thread.steer'),
    text: z.string().min(1).max(MOBILE_MAX_TEXT_BYTES),
    attachmentIds: z.array(z.string().uuid()).max(4).optional(),
  }),
  z.object({ op: z.literal('thread.abort') }),
  z.object({ op: z.literal('thread.rename'), title: z.string().min(1).max(256) }),
  z.object({ op: z.literal('thread.pin'), pinned: z.boolean() }),
  z.object({ op: z.literal('thread.archive'), archived: z.boolean() }),
  z.object({
    op: z.literal('thread.compact'),
    customInstructions: z
      .string()
      .max(8 * 1024)
      .optional(),
  }),
  z.object({
    op: z.literal('thread.create'),
    projectId: z.string().min(16).max(128),
    title: z.string().max(256).optional(),
    mode: z.enum(['ask', 'plan']).optional(),
    intent: z.enum(['ask', 'plan', 'run']).optional(),
    initialPrompt: z.string().min(1).max(MOBILE_MAX_TEXT_BYTES).optional(),
    checkout: mobileCheckoutSchema.optional(),
  }),
  z.object({ op: z.literal('operation.get'), operationId: z.string().uuid() }),
  z.object({ op: z.literal('thread.fork') }),
  z.object({ op: z.literal('review.diff'), ref: z.string().regex(/^[a-f0-9]{32}$/) }),
  z.object({
    op: z.literal('review.comment'),
    ref: z.string().regex(/^[a-f0-9]{32}$/),
    diffHash: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    side: z.enum(['before', 'after']),
    startLine: z.number().int().positive().max(100_000),
    endLine: z.number().int().positive().max(100_000),
    text: z
      .string()
      .min(1)
      .max(8 * 1024),
    selectedText: z
      .string()
      .max(8 * 1024)
      .optional(),
  }),
  z.object({ op: z.literal('models.list') }),
  z.object({
    op: z.literal('model.select'),
    provider: z.string().min(1).max(128),
    modelId: z.string().min(1).max(512),
  }),
  z.object({
    op: z.literal('thinking.select'),
    level: z.enum(['off', 'minimal', 'low', 'medium', 'high', 'xhigh']),
  }),
  z.object({
    op: z.literal('run.answer_input'),
    answer: z.string().min(1).max(MOBILE_MAX_TEXT_BYTES),
    expectedRunStateVersion: z.number().int().nonnegative(),
  }),
  z.object({ op: z.literal('ping') }),
])
export type MobileRequestPayload = z.infer<typeof requestPayloadSchema>

export const mobileRequestSchema = requestBaseSchema
  .extend({ payload: requestPayloadSchema })
  .superRefine((value, ctx) => {
    const needsThread =
      (value.payload.op.startsWith('thread.') && value.payload.op !== 'thread.create') ||
      value.payload.op === 'run.answer_input' ||
      value.payload.op === 'models.list' ||
      value.payload.op === 'model.select' ||
      value.payload.op === 'thinking.select' ||
      value.payload.op === 'review.diff' ||
      value.payload.op === 'review.comment'
    if (needsThread && !value.threadId)
      ctx.addIssue({ code: 'custom', message: 'threadId is required', path: ['threadId'] })
  })
export type MobileRequest = z.infer<typeof mobileRequestSchema>

export const mobileQrSchema = z.object({
  type: z.literal('openpi-mobile-pair'),
  version: z.literal(MOBILE_PROTOCOL_VERSION),
  hostId: z.string().min(16).max(128),
  endpoint: z.string().url(),
  ticket: z.string().min(32).max(256),
  expiresAt: z.string().datetime(),
})
export type MobileQrPayload = z.infer<typeof mobileQrSchema>

export const mobileErrorCodeSchema = z.enum([
  'unsupported_version',
  'unauthorized',
  'scope_denied',
  'request_in_progress',
  'request_outcome_unknown',
  'revoked',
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
  'internal_unavailable',
])
export type MobileErrorCode = z.infer<typeof mobileErrorCodeSchema>

export interface MobileEnvelope {
  protocolVersion: number
  kind: 'response' | 'event' | 'snapshot' | 'error'
  requestId?: string
  serverInstanceId: string
  sequence?: number
  cursor?: number
  threadId?: string
  epoch?: number
  revision?: number
  requiredScope?: string
  payload: unknown
}

export const mobileEnvelopeSchema = z.object({
  protocolVersion: z.literal(MOBILE_PROTOCOL_VERSION),
  kind: z.enum(['response', 'event', 'snapshot', 'error']),
  requestId: z.string().uuid().optional(),
  serverInstanceId: z.string().uuid(),
  sequence: z.number().int().nonnegative().optional(),
  cursor: z.number().int().nonnegative().optional(),
  threadId: z.string().min(16).max(128).optional(),
  epoch: z.number().int().nonnegative().optional(),
  revision: z.number().int().nonnegative().optional(),
  requiredScope: z.string().max(128).optional(),
  payload: z.unknown(),
})

export const mobileErrorSchema = z.object({
  code: mobileErrorCodeSchema,
  message: z.string().max(1024),
  current: z.unknown().optional(),
})

export function truncateMobileText(
  value: string,
  max = MOBILE_MAX_TEXT_BYTES
): { text: string; truncated: boolean } {
  if (Buffer.byteLength(value, 'utf8') <= max) return { text: value, truncated: false }
  let text = value
  const suffix = max >= Buffer.byteLength('…', 'utf8') ? '…' : ''
  const limit = max - Buffer.byteLength(suffix, 'utf8')
  while (Buffer.byteLength(text, 'utf8') > limit) text = text.slice(0, -1)
  return { text: `${text}${suffix}`, truncated: true }
}
