import { z } from 'zod'

const idSchema = z.string().uuid()
export const improvementRoleSchema = z.literal('self_improvement')
export type ImprovementRole = z.infer<typeof improvementRoleSchema>

export const improvementFindingStatusSchema = z.enum([
  'pending',
  'accepted',
  'rejected',
  'superseded',
])
export type ImprovementFindingStatus = z.infer<typeof improvementFindingStatusSchema>

export const improvementCycleStatusSchema = z.enum([
  'queued',
  'running',
  'evaluating',
  'shadow_review',
  'staged',
  'promoted',
  'rolled_back',
  'failed',
  'cancelled',
])
export type ImprovementCycleStatus = z.infer<typeof improvementCycleStatusSchema>

const evidenceUriSchema = z
  .string()
  .regex(/^evidence:\/\/[a-z]+\/.+/)
  .max(512)
const isoSchema = z.string().datetime()

export const improvementSettingsSchema = z.object({
  projectId: z.string().regex(/^project_[a-z0-9]+$/),
  projectPath: z.string().min(1).max(4096),
  indexLocally: z.boolean(),
  allowProviderExcerpts: z.boolean(),
  targetEligible: z.boolean(),
  automationUnlocked: z.boolean(),
  cleanShadowCycles: z.number().int().min(0).max(5),
  analysisBudgetPerDay: z.number().int().min(1).max(24),
  revision: z.number().int().positive(),
  updatedAt: isoSchema,
})
export type ImprovementSettings = z.infer<typeof improvementSettingsSchema>

export const improvementEvidenceSchema = z.object({
  id: idSchema,
  uri: evidenceUriSchema,
  projectId: z
    .string()
    .regex(/^project_[a-z0-9]+$/)
    .nullable(),
  kind: z.enum(['session', 'signal', 'run', 'research', 'diagnostic', 'evaluation']),
  title: z.string().min(1).max(240),
  excerpt: z.string().max(1_500),
  contentHash: z.string().regex(/^[a-f0-9]{64}$/),
  createdAt: isoSchema,
})
export type ImprovementEvidence = z.infer<typeof improvementEvidenceSchema>

export const improvementEvidenceResolutionSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('available'), evidence: improvementEvidenceSchema }),
  z.object({ status: z.literal('unavailable'), reason: z.string().min(1).max(500) }),
])
export type ImprovementEvidenceResolution = z.infer<typeof improvementEvidenceResolutionSchema>

export const researchSnapshotSchema = z.object({
  id: idSchema,
  projectId: z.string().regex(/^project_[a-z0-9]+$/),
  projectPath: z.string().min(1).max(4096),
  url: z.string().url().max(2_048),
  title: z.string().min(1).max(240),
  excerpt: z.string().min(1).max(1_500),
  contentHash: z.string().regex(/^[a-f0-9]{64}$/),
  evidenceUri: evidenceUriSchema,
  retrievedAt: isoSchema,
})
export type ResearchSnapshot = z.infer<typeof researchSnapshotSchema>

export const improvementFindingSchema = z.object({
  id: idSchema,
  projectId: z.string().regex(/^project_[a-z0-9]+$/),
  projectPath: z.string().min(1).max(4096),
  title: z.string().min(3).max(160),
  claim: z.string().min(8).max(2_000),
  reproduction: z.string().max(1_500),
  targetMetric: z.string().max(500),
  risk: z.enum(['low', 'high']),
  confidence: z.enum(['low', 'medium', 'high']),
  evidenceUris: z.array(evidenceUriSchema).min(1).max(20),
  status: improvementFindingStatusSchema,
  contentHash: z.string().regex(/^[a-f0-9]{64}$/),
  revision: z.number().int().positive(),
  rejectionReason: z.string().max(500).nullable(),
  createdAt: isoSchema,
  updatedAt: isoSchema,
})
export type ImprovementFinding = z.infer<typeof improvementFindingSchema>

export const improvementCycleSchema = z.object({
  id: idSchema,
  findingId: idSchema,
  findingRevision: z.number().int().positive(),
  projectId: z.string().regex(/^project_[a-z0-9]+$/),
  projectPath: z.string().min(1).max(4096),
  baselineSha: z.string().min(7).max(64),
  evidenceBundleHash: z.string().regex(/^[a-f0-9]{64}$/),
  executor: z.enum(['pi', 'codex_cli', 'external']),
  status: improvementCycleStatusSchema,
  candidateBranch: z.string().nullable(),
  resultSummary: z.string().max(2_000).nullable(),
  revision: z.number().int().positive(),
  createdAt: isoSchema,
  updatedAt: isoSchema,
})
export type ImprovementCycle = z.infer<typeof improvementCycleSchema>

export const improvementDiscoverySchema = z.object({
  id: idSchema,
  projectId: z.string().regex(/^project_[a-z0-9]+$/),
  projectPath: z.string().min(1).max(4096),
  source: z.enum(['signal', 'manual', 'run', 'diagnostic', 'research']),
  status: z.enum(['queued', 'reviewed', 'dismissed']),
  evidenceUris: z.array(evidenceUriSchema).max(20),
  eventCount: z.number().int().positive(),
  revision: z.number().int().positive(),
  createdAt: isoSchema,
  updatedAt: isoSchema,
})
export type ImprovementDiscovery = z.infer<typeof improvementDiscoverySchema>

export const improvementSnapshotSchema = z.object({
  controlSessionPath: z.string().nullable(),
  findings: z.array(improvementFindingSchema),
  cycles: z.array(improvementCycleSchema),
  discovery: z.array(improvementDiscoverySchema),
  research: z.array(researchSnapshotSchema),
  settings: z.array(improvementSettingsSchema),
  pendingCount: z.number().int().nonnegative(),
  activeCount: z.number().int().nonnegative(),
  queuedDiscoveryCount: z.number().int().nonnegative(),
})
export type ImprovementSnapshot = z.infer<typeof improvementSnapshotSchema>

export const codexReadinessSchema = z.object({
  available: z.boolean(),
  version: z.string().nullable(),
  reason: z.string().nullable(),
})
export type CodexReadiness = z.infer<typeof codexReadinessSchema>

export const improvementFindingCreateSchema = improvementFindingSchema.pick({
  projectPath: true,
  title: true,
  claim: true,
  reproduction: true,
  targetMetric: true,
  risk: true,
  confidence: true,
  evidenceUris: true,
})

export const improvementFindingActionSchema = z.object({
  id: idSchema,
  expectedRevision: z.number().int().positive(),
  status: improvementFindingStatusSchema,
  rejectionReason: z.string().max(500).optional(),
})

export const improvementSettingsUpdateSchema = z.object({
  projectPath: z.string().min(1).max(4096),
  expectedRevision: z.number().int().positive().optional(),
  allowProviderExcerpts: z.boolean().optional(),
  targetEligible: z.boolean().optional(),
  analysisBudgetPerDay: z.number().int().min(1).max(24).optional(),
})

export const improvementEvidenceSearchSchema = z.object({
  query: z.string().trim().min(1).max(300),
  projectPath: z.string().min(1).max(4096).optional(),
})

export const improvementCycleStartSchema = z.object({
  findingId: idSchema,
  expectedFindingRevision: z.number().int().positive(),
  executor: z.enum(['pi', 'codex_cli', 'external']),
})

export const improvementHandoffExportSchema = z.object({
  cycleId: idSchema,
})

export const improvementSignalCaptureSchema = z.object({
  insightId: z.string().trim().min(1).max(200),
})

export const improvementDiscoveryQueueSchema = z.object({
  projectPath: z.string().min(1).max(4096),
  source: z.enum(['manual', 'run', 'diagnostic']).default('manual'),
  evidenceUris: z.array(evidenceUriSchema).max(20).default([]),
})

export const improvementDiscoveryActionSchema = z.object({
  id: idSchema,
  expectedRevision: z.number().int().positive(),
  status: z.enum(['reviewed', 'dismissed']),
})

export const researchSnapshotImportSchema = researchSnapshotSchema.pick({
  projectPath: true,
  url: true,
  title: true,
  excerpt: true,
})

export const improvementControlRequestSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('status') }),
  z.object({
    action: z.literal('search'),
    projectPath: z.string().min(1).max(4096),
    query: z.string().trim().min(1).max(300),
  }),
  z.object({
    action: z.literal('open'),
    projectPath: z.string().min(1).max(4096),
    uri: evidenceUriSchema,
  }),
  z.object({ action: z.literal('create'), finding: improvementFindingCreateSchema }),
])
export type ImprovementControlRequest = z.infer<typeof improvementControlRequestSchema>

export const improvementHandoffSchema = z.object({
  cycle: improvementCycleSchema,
  finding: improvementFindingSchema,
  evidence: z.array(improvementEvidenceSchema).max(20),
  prompt: z.string().max(8_000),
  manifestHash: z.string().regex(/^[a-f0-9]{64}$/),
})
export type ImprovementHandoff = z.infer<typeof improvementHandoffSchema>
