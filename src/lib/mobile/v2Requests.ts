import { z } from 'zod'
import { mobileGitRequestPayloadSchemas } from './git'
import { mobileVisibleSurfaceSchema } from './v2Scopes'
import { mobileAttachmentMimeSchema, mobileThreadModeSchema } from './v2Types'
import { mobileWorkspaceRequestPayloadSchemas } from './workspace'
import { mobileWorkspaceSaveRequestPayloadSchemas } from './workspaceSave'

export const mobileV2RequestPayloadSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('sync'), cursor: z.number().int().nonnegative().optional() }),
  z.object({ op: z.literal('projects.list'), cursor: z.number().int().nonnegative().optional() }),
  z.object({ op: z.literal('cockpit.overview') }),
  z.object({ op: z.literal('attention.list'), cursor: z.number().int().nonnegative().optional() }),
  z.object({ op: z.literal('usage.summary') }),
  z.object({ op: z.literal('operations.overview') }),
  z.object({ op: z.literal('factory.list') }),
  z.object({ op: z.literal('services.list'), projectId: z.string().uuid() }),
  z.object({
    op: z.literal('operations.receipts.list'),
    projectId: z.string().uuid().optional(),
    threadId: z.string().uuid().optional(),
    cursor: z.number().int().nonnegative().optional(),
  }),
  z.object({
    op: z.literal('control.pause_all'),
    mode: z.enum(['after_tool', 'now']),
  }),
  z.object({
    op: z.literal('control.resume_all'),
    challengeId: z.string().uuid(),
    approvalId: z.string().uuid(),
    operationHash: z.string().regex(/^[a-f0-9]{64}$/),
    keyId: z.string().min(16).max(128),
    signature: z
      .string()
      .regex(/^[A-Za-z0-9+/]+={0,2}$/)
      .max(2048),
  }),
  z.object({
    op: z.literal('approval.key.register'),
    keyId: z.string().min(16).max(128),
    publicKey: z
      .string()
      .regex(/^[A-Za-z0-9+/]+={0,2}$/)
      .max(2048),
  }),
  z.object({
    op: z.literal('approval.challenge'),
    approvalId: z.string().uuid().optional(),
    operationHash: z
      .string()
      .regex(/^[a-f0-9]{64}$/)
      .optional(),
    decision: z.enum(['approve', 'deny']),
  }),
  z.object({
    op: z.literal('approval.resolve'),
    challengeId: z.string().uuid().optional(),
    approvalId: z.string().uuid().optional(),
    operationHash: z.string().regex(/^[a-f0-9]{64}$/),
    decision: z.enum(['approve', 'deny']),
    keyId: z.string().min(16).max(128).optional(),
    signature: z
      .string()
      .regex(/^[A-Za-z0-9+/]+={0,2}$/)
      .max(2048)
      .optional(),
  }),
  z.object({
    op: z.literal('approval.v2.list'),
  }),
  z.object({
    op: z.literal('approval.v2.challenge'),
    approvalId: z.string().uuid(),
    decision: z.enum(['approve', 'deny']),
  }),
  z.object({
    op: z.literal('approval.v2.resolve'),
    challengeId: z.string().uuid(),
    keyId: z.string().min(16).max(128),
    signature: z
      .string()
      .regex(/^[A-Za-z0-9+/]+={0,2}$/)
      .max(2048),
  }),
  z.object({
    op: z.literal('scope.upgrade.key.register'),
    enrollmentId: z.string().uuid(),
    nonce: z.string().regex(/^[A-Za-z0-9_-]{32,128}$/),
    keyId: z.string().min(16).max(128),
    publicKey: z
      .string()
      .regex(/^[A-Za-z0-9+/]+={0,2}$/)
      .max(2048),
  }),
  // Desktop creates scope offers through its own UI. Mobile may only fetch
  // and acknowledge an offer already bound to its paired device.
  z.object({ op: z.literal('scope.upgrade.pending') }),
  z.object({
    op: z.literal('scope.upgrade.confirm'),
    offerId: z.string().uuid(),
    nonce: z.string().regex(/^[A-Za-z0-9_-]{32,128}$/),
    keyId: z.string().min(16).max(128),
    signature: z
      .string()
      .regex(/^[A-Za-z0-9+/]+={0,2}$/)
      .max(2048),
  }),
  z.object({
    op: z.literal('presence.update'),
    projectId: z.string().uuid(),
    threadId: z.string().uuid().nullable().default(null),
    surface: mobileVisibleSurfaceSchema,
    sequence: z.number().int().nonnegative(),
  }),
  z.object({ op: z.literal('presence.clear') }),
  z.object({
    op: z.literal('catalog.search'),
    query: z.string().max(128),
    cursor: z.number().int().nonnegative().optional(),
  }),
  z.object({
    op: z.literal('threads.list'),
    projectId: z.string().uuid(),
    cursor: z.number().int().nonnegative().optional(),
  }),
  z.object({ op: z.literal('thread.open'), threadId: z.string().uuid() }),
  z.object({
    op: z.literal('thread.history'),
    threadId: z.string().uuid(),
    cursor: z.number().int().nonnegative().optional(),
  }),
  z.object({
    op: z.literal('thread.prompt'),
    text: z
      .string()
      .min(1)
      .max(16 * 1024),
    attachmentIds: z.array(z.string().uuid()).max(4).optional(),
  }),
  z.object({
    op: z.literal('thread.follow_up'),
    text: z
      .string()
      .min(1)
      .max(16 * 1024),
    attachmentIds: z.array(z.string().uuid()).max(4).optional(),
  }),
  z.object({
    op: z.literal('thread.steer'),
    text: z
      .string()
      .min(1)
      .max(16 * 1024),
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
    projectId: z.string().uuid(),
    title: z.string().max(256).optional(),
    mode: z.enum(['ask', 'plan']).optional(),
    intent: z.enum(['ask', 'plan', 'run']).optional(),
    initialPrompt: z
      .string()
      .min(1)
      .max(16 * 1024)
      .optional(),
    checkout: z.enum(['current', 'worktree']).optional(),
  }),
  z.object({ op: z.literal('operation.get'), operationId: z.string().uuid() }),
  z.object({ op: z.literal('thread.fork') }),
  z.object({
    op: z.literal('attachment.begin'),
    name: z.string().min(1).max(128),
    mime: mobileAttachmentMimeSchema,
    size: z
      .number()
      .int()
      .positive()
      .max(5 * 1024 * 1024),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  z.object({
    op: z.literal('attachment.chunk'),
    attachmentId: z.string().uuid(),
    sequence: z.number().int().nonnegative(),
    data: z
      .string()
      .regex(/^[A-Za-z0-9+/]+={0,2}$/)
      .max(50_000),
  }),
  z.object({ op: z.literal('attachment.commit'), attachmentId: z.string().uuid() }),
  z.object({ op: z.literal('attachment.cancel'), attachmentId: z.string().uuid() }),
  z.object({ op: z.literal('review.diff'), ref: z.string().regex(/^[a-f0-9]{32}$/) }),
  z.object({
    op: z.literal('review.comment'),
    ref: z.string().regex(/^[a-f0-9]{32}$/),
    diffHash: z.string().regex(/^[a-f0-9]{64}$/),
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
  z.object({ op: z.literal('thread.mode.set'), mode: mobileThreadModeSchema }),
  z.object({ op: z.literal('side.create') }),
  z.object({
    op: z.literal('side.send_to_parent'),
    text: z
      .string()
      .min(1)
      .max(8 * 1024),
  }),
  z.object({
    op: z.literal('goal.start'),
    text: z
      .string()
      .min(1)
      .max(16 * 1024),
  }),
  z.object({
    op: z.literal('goal.pause'),
    mode: z.enum(['now', 'after_tool']).default('now'),
    expectedRunStateVersion: z.number().int().nonnegative(),
  }),
  z.object({
    op: z.literal('goal.resume'),
    expectedRunStateVersion: z.number().int().nonnegative(),
  }),
  z.object({
    op: z.literal('goal.request_changes'),
    text: z
      .string()
      .min(1)
      .max(8 * 1024),
    expectedRunStateVersion: z.number().int().nonnegative(),
  }),
  z.object({
    op: z.literal('goal.answer_input'),
    answer: z
      .string()
      .min(1)
      .max(16 * 1024),
    expectedRunStateVersion: z.number().int().nonnegative(),
  }),
  // v2 initially shipped the run name. Keep it parseable while clients move
  // to the canonical Goal terminology.
  z.object({
    op: z.literal('run.answer_input'),
    answer: z
      .string()
      .min(1)
      .max(16 * 1024),
    expectedRunStateVersion: z.number().int().nonnegative(),
  }),
  z.object({ op: z.literal('ping') }),
  ...mobileWorkspaceRequestPayloadSchemas,
  ...mobileWorkspaceSaveRequestPayloadSchemas,
  ...mobileGitRequestPayloadSchemas,
])

export type MobileV2RequestPayload = z.infer<typeof mobileV2RequestPayloadSchema>
