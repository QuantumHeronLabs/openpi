import { z } from 'zod'

/** Optional grants are additive to the established v2 pairing baseline. */
export const mobileOptionalScopeValues = [
  'workspace:read',
  'workspace:write',
  'git:read',
  'git:stage',
  'git:commit',
  'git:push',
  'approvals:v2',
  'agent:tools',
] as const

export const mobileOptionalScopeSchema = z.enum(mobileOptionalScopeValues)
export type MobileOptionalScope = z.infer<typeof mobileOptionalScopeSchema>

/** Keeps persisted grants deterministic while retaining every supported scope. */
export function orderedOptionalMobileScopes(
  scopes: ReadonlySet<MobileOptionalScope>
): MobileOptionalScope[] {
  return mobileOptionalScopeValues.filter((scope) => scopes.has(scope))
}

export const mobileEditorGrantBundleValues = [
  'editor_read',
  'editor_write',
  'git_stage',
  'git_commit',
  'git_push',
  'agent_tools',
] as const
export const mobileEditorGrantBundleSchema = z.enum(mobileEditorGrantBundleValues)
export type MobileEditorGrantBundle = z.infer<typeof mobileEditorGrantBundleSchema>

/** Omitted by older Desktops; Android hides editor-grant controls in that case. */
export const mobileV2FeatureValues = [
  'editor_grants_v1',
  'approval_v2',
  'factory_read_v1',
  'service_links_v1',
] as const
export const mobileV2FeatureSchema = z.enum(mobileV2FeatureValues)
export type MobileV2Feature = z.infer<typeof mobileV2FeatureSchema>

export const mobileRequestedOptionalScopesSchema = z
  .array(mobileOptionalScopeSchema)
  .min(1)
  .max(mobileOptionalScopeValues.length)
  .superRefine((scopes, context) => {
    if (new Set(scopes).size !== scopes.length)
      context.addIssue({ code: 'custom', message: 'Requested scopes must be unique.' })
  })

export const mobileScopeUpgradeOfferSchema = z.object({
  offerId: z.string().uuid(),
  serverInstanceId: z.string().uuid(),
  hostId: z.string().uuid(),
  deviceId: z.string().uuid(),
  nonce: z.string().regex(/^[A-Za-z0-9_-]{32,128}$/),
  keyId: z.string().min(16).max(128),
  scopes: mobileRequestedOptionalScopesSchema,
  issuedAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
})
export type MobileScopeUpgradeOffer = z.infer<typeof mobileScopeUpgradeOfferSchema>

/** Desktop-issued one-time authorization to enroll the editor Keystore key. */
export const mobileScopeUpgradeEnrollmentSchema = z.object({
  enrollmentId: z.string().uuid(),
  serverInstanceId: z.string().uuid(),
  hostId: z.string().uuid(),
  deviceId: z.string().uuid(),
  nonce: z.string().regex(/^[A-Za-z0-9_-]{32,128}$/),
  scopes: mobileRequestedOptionalScopesSchema,
  issuedAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
})
export type MobileScopeUpgradeEnrollment = z.infer<typeof mobileScopeUpgradeEnrollmentSchema>

export const mobileScopeUpgradePendingSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('none') }),
  z.object({ kind: z.literal('enrollment'), enrollment: mobileScopeUpgradeEnrollmentSchema }),
  z.object({ kind: z.literal('offer'), offer: mobileScopeUpgradeOfferSchema }),
])
export type MobileScopeUpgradePending = z.infer<typeof mobileScopeUpgradePendingSchema>

export const mobileVisibleSurfaceSchema = z.enum([
  'inbox',
  'project_chats',
  'thread',
  'review',
  'files',
  'file_editor',
  'file_diff',
  'git_changes',
  'search',
  'connections',
])
export type MobileVisibleSurface = z.infer<typeof mobileVisibleSurfaceSchema>

/**
 * These are main-owned operation labels, never client-provided commands. The
 * restricted alphabet keeps the delimiter-based signed payload unambiguous.
 */
export const mobileApprovalV2OperationKindSchema = z.string().regex(/^[a-z][a-z0-9_.-]{0,63}$/)
export type MobileApprovalV2OperationKind = z.infer<typeof mobileApprovalV2OperationKindSchema>

export const mobileApprovalV2ChallengeSchema = z.object({
  challengeId: z.string().uuid(),
  approvalId: z.string().uuid(),
  serverInstanceId: z.string().uuid(),
  hostId: z.string().uuid(),
  deviceId: z.string().uuid(),
  keyId: z.string().min(16).max(128),
  projectId: z.string().uuid(),
  threadId: z.string().uuid().nullable(),
  surface: mobileVisibleSurfaceSchema,
  origin: z.enum(['desktop', 'mobile', 'agent']),
  epoch: z.number().int().nonnegative(),
  revision: z.number().int().nonnegative(),
  operationKind: mobileApprovalV2OperationKindSchema,
  operationHash: z.string().regex(/^[a-f0-9]{64}$/),
  decision: z.enum(['approve', 'deny']),
  issuedAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
})
export type MobileApprovalV2Challenge = z.infer<typeof mobileApprovalV2ChallengeSchema>
