import { z } from 'zod'
import {
  mobileEditorGrantBundleSchema,
  mobileOptionalScopeSchema,
  mobileOptionalScopeValues,
} from './mobile/v2Scopes'

export const MOBILE_GATEWAY_PORT = 8788

export const mobileAccessSettingsSchema = z.object({
  enabled: z.boolean(),
  address: z.string().trim().min(1).max(128).nullable(),
})
export type MobileAccessSettings = z.infer<typeof mobileAccessSettingsSchema>

export const mobileAccessDeviceSchema = z.object({
  deviceId: z.string().uuid(),
  displayName: z.string().min(1).max(128),
  revoked: z.boolean(),
  lastSeenAt: z.string().datetime().nullable(),
  editorScopes: z.array(mobileOptionalScopeSchema).max(mobileOptionalScopeValues.length),
})
export type MobileAccessDevice = z.infer<typeof mobileAccessDeviceSchema>

export const mobileAccessStatusSchema = z.object({
  enabled: z.boolean(),
  running: z.boolean(),
  address: z.string().max(128).nullable(),
  addresses: z.array(z.string().max(128)).max(32),
  port: z.literal(MOBILE_GATEWAY_PORT),
  lastError: z.string().max(256).nullable(),
  devices: z.array(mobileAccessDeviceSchema).max(5),
})
export type MobileAccessStatus = z.infer<typeof mobileAccessStatusSchema>

export const mobileAccessPairingSchema = z.object({
  payload: z.string().min(1).max(4096),
  qrDataUrl: z.string().startsWith('data:image/').max(512_000),
  endpoint: z.string().url().max(512),
  expiresAt: z.string().datetime(),
})
export type MobileAccessPairing = z.infer<typeof mobileAccessPairingSchema>

export const mobileAccessPairingRequestSchema = z.object({
  version: z.union([z.literal(1), z.literal(2)]).default(1),
})
export type MobileAccessPairingRequest = z.infer<typeof mobileAccessPairingRequestSchema>

export const mobileAccessRevokeSchema = z.object({ deviceId: z.string().uuid() })

export const mobileAccessEditorGrantSchema = z.object({
  deviceId: z.string().uuid(),
  bundle: mobileEditorGrantBundleSchema,
})
export type MobileAccessEditorGrant = z.infer<typeof mobileAccessEditorGrantSchema>

export const mobileAccessEditorResetSchema = z.object({ deviceId: z.string().uuid() })
