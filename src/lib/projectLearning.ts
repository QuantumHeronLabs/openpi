import { z } from 'zod'
import { insightEvidenceSchema, savedInsightSchema } from './insights'

export const memoryKindSchema = z.enum(['fact', 'convention', 'decision', 'pitfall'])
export type MemoryKind = z.infer<typeof memoryKindSchema>

export const memoryStatusSchema = z.enum(['pending', 'approved', 'rejected', 'stale', 'superseded'])
export type MemoryStatus = z.infer<typeof memoryStatusSchema>

export const skillStatusSchema = z.enum([
  'pending',
  'approved',
  'installed',
  'rejected',
  'superseded',
])
export type SkillStatus = z.infer<typeof skillStatusSchema>

const idSchema = z.string().uuid()
const evidenceUriSchema = z
  .string()
  .max(512)
  .regex(/^evidence:\/\/[a-z]+\/.+/)

export const projectMemorySchema = z.object({
  id: idSchema,
  projectId: z.string().regex(/^project_[a-z0-9]+$/),
  kind: memoryKindSchema,
  title: z.string().trim().min(3).max(160),
  body: z.string().trim().min(8).max(1_600),
  tags: z.array(z.string().trim().min(1).max(48)).max(12),
  confidence: z.enum(['low', 'medium', 'high']),
  status: memoryStatusSchema,
  evidenceUris: z.array(evidenceUriSchema).min(1).max(12),
  sourceSignalId: idSchema.nullable(),
  sourceRunId: idSchema.nullable(),
  contentHash: z.string().regex(/^[a-f0-9]{64}$/),
  revision: z.number().int().positive(),
  supersedesId: idSchema.nullable(),
  rejectionReason: z.string().trim().min(1).max(500).nullable(),
  approvedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
})
export type ProjectMemory = z.infer<typeof projectMemorySchema>

export const projectSkillProposalSchema = z.object({
  id: idSchema,
  projectId: z.string().regex(/^project_[a-z0-9]+$/),
  procedureKey: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  title: z.string().trim().min(3).max(160),
  markdown: z.string().min(80).max(20_000),
  evidenceUris: z.array(evidenceUriSchema).min(2).max(12),
  sourceRunIds: z.array(idSchema).min(2).max(12),
  contentHash: z.string().regex(/^[a-f0-9]{64}$/),
  revision: z.number().int().positive(),
  status: skillStatusSchema,
  discoveryStatus: z.enum(['none', 'pending_reload', 'verified', 'failed']),
  rejectionReason: z.string().trim().min(1).max(500).nullable(),
  installedPath: z.string().min(1).max(4096).nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
})
export type ProjectSkillProposal = z.infer<typeof projectSkillProposalSchema>

export const learningSummarySchema = z.object({
  pending: z.number().int().nonnegative(),
  approved: z.number().int().nonnegative(),
  stale: z.number().int().nonnegative(),
})

export const projectLearningSnapshotSchema = z.object({
  projectId: z.string().regex(/^project_[a-z0-9]+$/),
  projectPath: z.string().min(1),
  memories: z.array(projectMemorySchema),
  skills: z.array(projectSkillProposalSchema),
  savedInsights: z.array(savedInsightSchema),
  summary: learningSummarySchema,
  policy: z.object({
    revision: z.number().int().nonnegative(),
    memoryPolicy: z.enum(['off', 'propose', 'curated']),
    contextSources: z.array(z.enum(['session', 'runs', 'review', 'signals', 'memory'])),
  }),
})
export type ProjectLearningSnapshot = z.infer<typeof projectLearningSnapshotSchema>

export const promoteInsightRequestSchema = z.object({
  insightId: idSchema,
  workspacePath: z.string().min(1),
  kind: memoryKindSchema,
  title: z.string().trim().min(3).max(160),
  body: z.string().trim().min(8).max(1_600),
  tags: z.array(z.string().trim().min(1).max(48)).max(12),
  expectedExistingRevision: z.number().int().positive().optional(),
})

export const memoryUpdateRequestSchema = z.object({
  id: idSchema,
  expectedRevision: z.number().int().positive(),
  kind: memoryKindSchema.optional(),
  title: z.string().trim().min(3).max(160).optional(),
  body: z.string().trim().min(8).max(1_600).optional(),
  tags: z.array(z.string().trim().min(1).max(48)).max(12).optional(),
  confidence: z.enum(['low', 'medium', 'high']).optional(),
})

export const memoryActionRequestSchema = z.object({
  id: idSchema,
  expectedRevision: z.number().int().positive(),
  rejectionReason: z.string().trim().min(1).max(500).optional(),
})

export const learningListRequestSchema = z.object({ workspacePath: z.string().min(1) })

export const evidenceOpenRequestSchema = z.object({
  workspacePath: z.string().min(1),
  evidenceUri: evidenceUriSchema,
})

const evidenceAvailabilitySchema = z.enum(['available', 'unavailable'])
export const evidenceResolutionSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('signal'),
    uri: evidenceUriSchema,
    availability: evidenceAvailabilitySchema,
    reason: z.string().nullable(),
    title: z.string().nullable(),
    toolCallId: z.string().nullable(),
    sessionAvailable: z.boolean(),
    evidence: z.array(insightEvidenceSchema).max(5),
  }),
  z.object({
    kind: z.literal('run'),
    uri: evidenceUriSchema,
    availability: evidenceAvailabilitySchema,
    reason: z.string().nullable(),
    title: z.string().nullable(),
    stateVersion: z.number().int().nonnegative().nullable(),
    receipt: z
      .object({ headSha: z.string(), diffHash: z.string(), approvedHeadSha: z.string() })
      .nullable(),
    checks: z.array(
      z.object({ label: z.string(), result: z.string(), toolCallId: z.string().nullable() })
    ),
    files: z.array(z.string()).max(80),
  }),
])
export type EvidenceResolution = z.infer<typeof evidenceResolutionSchema>

export const recallQuerySchema = z.object({
  query: z.string().trim().min(1).max(300),
  kinds: z.array(memoryKindSchema).max(4).optional(),
  limit: z.number().int().min(1).max(5).optional(),
})
export type RecallQuery = z.infer<typeof recallQuerySchema>

export const recallMatchSchema = projectMemorySchema.pick({
  id: true,
  revision: true,
  kind: true,
  title: true,
  body: true,
  confidence: true,
  evidenceUris: true,
})
export type RecallMatch = z.infer<typeof recallMatchSchema>

export const runLearningProposalSchema = z.object({
  kind: memoryKindSchema,
  title: z.string().trim().min(3).max(160),
  body: z.string().trim().min(8).max(1_600),
  tags: z.array(z.string().trim().min(1).max(48)).max(12),
  confidence: z.enum(['low', 'medium', 'high']),
  evidenceUris: z.array(evidenceUriSchema).min(1).max(12),
})
export type RunLearningProposal = z.infer<typeof runLearningProposalSchema>

export const runLearningSubmissionSchema = z
  .object({
    runId: idSchema,
    contractVersion: z.number().int().positive(),
    proposals: z.array(runLearningProposalSchema).max(2),
    nothingReusableReason: z.string().trim().min(8).max(600).optional(),
  })
  .refine((value) => value.proposals.length > 0 || Boolean(value.nothingReusableReason), {
    message: 'A proposal or reusable-learning explanation is required.',
  })
export type RunLearningSubmission = z.infer<typeof runLearningSubmissionSchema>

export function memoryKindForSignal(
  category: z.infer<typeof savedInsightSchema>['category']
): MemoryKind {
  switch (category) {
    case 'architecture':
    case 'pattern':
      return 'convention'
    case 'tradeoff':
      return 'decision'
    case 'risk':
    case 'debugging':
      return 'pitfall'
    case 'learning':
      return 'fact'
    default: {
      const exhaustive: never = category
      return exhaustive
    }
  }
}
