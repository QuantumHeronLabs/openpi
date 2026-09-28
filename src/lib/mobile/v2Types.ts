import { z } from 'zod'

export const mobileAttachmentMimeSchema = z.enum([
  'image/png',
  'image/jpeg',
  'image/webp',
  'text/plain',
  'text/markdown',
  'application/json',
  'application/xml',
  'text/xml',
])
export type MobileAttachmentMime = z.infer<typeof mobileAttachmentMimeSchema>

export const mobileV2AttachmentInfoSchema = z.object({
  attachmentId: z.string().uuid(),
  name: z.string().min(1).max(128),
  mime: mobileAttachmentMimeSchema,
  size: z
    .number()
    .int()
    .positive()
    .max(5 * 1024 * 1024),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
})
export type MobileV2AttachmentInfo = z.infer<typeof mobileV2AttachmentInfoSchema>

export const mobileThreadModeSchema = z.enum(['ask', 'plan', 'goal', 'side'])
export type MobileThreadMode = z.infer<typeof mobileThreadModeSchema>

export const mobileThreadActionSchema = z.enum([
  'rename',
  'pin',
  'unpin',
  'archive',
  'restore',
  'compact',
  'fork',
  'side_create',
  'review',
])
export type MobileThreadAction = z.infer<typeof mobileThreadActionSchema>

export const mobileThreadActionContextSchema = z
  .object({
    epoch: z.number().int().nonnegative(),
    revision: z.number().int().nonnegative(),
    actions: z.array(mobileThreadActionSchema).max(9),
  })
  .superRefine((value, context) => {
    if (new Set(value.actions).size !== value.actions.length) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['actions'],
        message: 'Actions must be unique',
      })
    }
  })
export type MobileThreadActionContext = z.infer<typeof mobileThreadActionContextSchema>

export const mobileLifecycleSchema = z.enum([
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
export type MobileLifecycle = z.infer<typeof mobileLifecycleSchema>

export const mobileActivityKindSchema = z.enum([
  'workspace_read',
  'workspace_edit',
  'verification',
  'delegation',
  'compaction',
  'retry',
  'approval',
  'input',
])
export const mobileActivityStateSchema = z.enum(['running', 'succeeded', 'failed'])
export const mobileActivitySchema = z.object({
  kind: mobileActivityKindSchema,
  state: mobileActivityStateSchema,
  count: z.number().int().nonnegative().max(999),
  at: z.string().datetime(),
})
export type MobileActivity = z.infer<typeof mobileActivitySchema>

export const mobileAuthoritySchema = z.enum([
  'read_only',
  'desktop_policy',
  'durable_run',
  'side_read_only',
])
export type MobileAuthority = z.infer<typeof mobileAuthoritySchema>

export const mobileAttentionKindSchema = z.enum([
  'approval',
  'input',
  'review',
  'blocked',
  'failure',
])
export type MobileAttentionKind = z.infer<typeof mobileAttentionKindSchema>

export const mobileRiskLevelSchema = z.enum(['low', 'medium', 'high'])

/** Sanitized, display-only work that needs the user's attention. */
export const mobileAttentionItemSchema = z.object({
  attentionId: z.string().regex(/^[a-f0-9]{32}$/),
  kind: mobileAttentionKindSchema,
  priority: z.number().int().min(0).max(999),
  projectId: z.string().uuid(),
  projectName: z.string().min(1).max(256),
  threadId: z.string().uuid(),
  threadTitle: z.string().max(256),
  publicSummary: z.string().min(1).max(256),
  lifecycle: mobileLifecycleSchema,
  createdAt: z.string().datetime(),
  approvalId: z.string().uuid().optional(),
  operationHash: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
  riskLevel: mobileRiskLevelSchema.optional(),
  expectedEffect: z.string().max(256).optional(),
  recoverySummary: z.string().max(256).optional(),
  expiresAt: z.string().datetime().nullable().optional(),
})
export type MobileAttentionItem = z.infer<typeof mobileAttentionItemSchema>

export const mobileControlModeSchema = z.enum(['after_tool', 'now'])
export type MobileControlMode = z.infer<typeof mobileControlModeSchema>

export const mobileControlStateSchema = z.object({
  paused: z.boolean(),
  mode: mobileControlModeSchema.nullable(),
  epoch: z.number().int().nonnegative(),
  pausedAt: z.string().datetime().nullable(),
  pausedRunCount: z.number().int().nonnegative().max(999),
})
export type MobileControlState = z.infer<typeof mobileControlStateSchema>

export const mobileAttentionPageSchema = z.object({
  generatedAt: z.string().datetime(),
  items: z.array(mobileAttentionItemSchema).max(50),
  nextCursor: z.number().int().nonnegative().nullable(),
  controlState: mobileControlStateSchema.optional(),
})
export type MobileAttentionPage = z.infer<typeof mobileAttentionPageSchema>

export const mobileUsageSummarySchema = z.object({
  generatedAt: z.string().datetime(),
  totalTokens: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  inputTokens: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  outputTokens: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  cost: z.number().nonnegative().max(Number.MAX_SAFE_INTEGER),
  activeRuns: z.number().int().nonnegative().max(999),
  attentionCount: z.number().int().nonnegative().max(999),
})
export type MobileUsageSummary = z.infer<typeof mobileUsageSummarySchema>

export const mobileProjectHealthStateSchema = z.enum([
  'safe_to_continue',
  'needs_review',
  'needs_attention',
  'unknown',
])
export type MobileProjectHealthState = z.infer<typeof mobileProjectHealthStateSchema>

export const mobileProjectHealthSchema = z.object({
  projectId: z.string().uuid(),
  state: mobileProjectHealthStateSchema,
  reason: z.string().max(256),
  updatedAt: z.string().datetime(),
  activeCount: z.number().int().nonnegative().max(999),
  attentionCount: z.number().int().nonnegative().max(999),
  reviewFileCount: z.number().int().nonnegative().max(999),
})
export type MobileProjectHealth = z.infer<typeof mobileProjectHealthSchema>

export const mobileHandoffStateSchema = z.enum(['live', 'recovering', 'stale', 'requires_repair'])
export type MobileHandoffState = z.infer<typeof mobileHandoffStateSchema>

export const mobileHandoffSchema = z.object({
  state: mobileHandoffStateSchema,
  reason: z.string().max(256),
  updatedAt: z.string().datetime(),
})
export type MobileHandoff = z.infer<typeof mobileHandoffSchema>

export const mobileOperationalReceiptSchema = z.object({
  receiptId: z.string().regex(/^[a-f0-9]{32}$/),
  projectId: z.string().uuid(),
  threadId: z.string().uuid().nullable(),
  origin: z.enum(['desktop', 'mobile']),
  kind: z.enum(['agent_turn', 'run', 'mobile_request', 'recovery']),
  outcome: z.enum(['accepted', 'completed', 'needs_review', 'failed', 'stale']),
  summary: z.string().max(256),
  changedFileCount: z.number().int().nonnegative().max(999),
  reviewFileCount: z.number().int().nonnegative().max(999),
  testStatus: z.enum(['passed', 'failed', 'unknown']),
  elapsedMs: z.number().int().nonnegative().max(86_400_000).nullable(),
  cost: z.number().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable(),
  requiresReview: z.boolean(),
  recoverySummary: z.string().max(256).nullable(),
  at: z.string().datetime(),
})
export type MobileOperationalReceipt = z.infer<typeof mobileOperationalReceiptSchema>
