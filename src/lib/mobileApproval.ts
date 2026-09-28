import { z } from 'zod'

export const mobileApprovalItemSchema = z.object({
  approvalId: z.string().uuid(),
  requestId: z.string().uuid(),
  deviceId: z.string().uuid(),
  threadId: z.string().uuid(),
  epoch: z.number().int().nonnegative(),
  toolName: z.string().min(1).max(64),
  toolCallId: z.string().min(1).max(128),
  operationHash: z.string().regex(/^[a-f0-9]{64}$/),
  reason: z.string().max(256),
  createdAt: z.string().datetime(),
  expiresAt: z.string().datetime(),
  state: z.literal('pending'),
})
export type MobileApprovalItem = z.infer<typeof mobileApprovalItemSchema>

export const mobileApprovalActionSchema = z.object({
  approvalId: z.string().uuid(),
  operationHash: z.string().regex(/^[a-f0-9]{64}$/),
})
export type MobileApprovalAction = z.infer<typeof mobileApprovalActionSchema>
