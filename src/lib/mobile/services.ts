import { z } from 'zod'

export const MOBILE_SERVICE_LIMIT = 12
export const MOBILE_FACTORY_LIMIT = 50

export const mobileServiceStateSchema = z.enum(['running', 'degraded', 'stopped', 'unknown'])

export const mobileServiceLinkSchema = z.object({
  serviceId: z.string().uuid(),
  name: z.string().min(1).max(80),
  state: mobileServiceStateSchema,
  url: z.string().url().max(2048),
  updatedAt: z.string().datetime(),
})

export const mobileServicePageSchema = z.object({
  projectId: z.string().uuid(),
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  items: z.array(mobileServiceLinkSchema).max(MOBILE_SERVICE_LIMIT),
})

export const mobileFactoryCandidateSchema = z.object({
  candidateId: z.string().uuid(),
  roster: z.string().min(1).max(128),
  state: z.string().min(1).max(64),
  capUsd: z.number().min(0.01).max(5),
  spendUsd: z.number().nonnegative(),
  dirtyChangeCount: z.number().int().nonnegative().max(100_000),
  elapsedMs: z.number().int().nonnegative(),
  error: z.string().max(500).nullable().optional(),
  reviewReady: z.boolean(),
})

export const mobileFactoryGroupSchema = z.object({
  groupId: z.string().uuid(),
  candidateCount: z.number().int().min(1).max(2),
  totalCapUsd: z.number().min(0.01).max(10),
  updatedAt: z.string().datetime(),
  candidates: z.array(mobileFactoryCandidateSchema).min(1).max(2),
})

export const mobileFactoryPageSchema = z.object({
  items: z.array(mobileFactoryGroupSchema).max(MOBILE_FACTORY_LIMIT),
})

export type MobileServiceLink = z.infer<typeof mobileServiceLinkSchema>
export type MobileServicePage = z.infer<typeof mobileServicePageSchema>
export type MobileFactoryCandidate = z.infer<typeof mobileFactoryCandidateSchema>
export type MobileFactoryGroup = z.infer<typeof mobileFactoryGroupSchema>
export type MobileFactoryPage = z.infer<typeof mobileFactoryPageSchema>
