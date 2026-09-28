import { mobileQrSchema } from '../../src/lib/mobile'
import { mobileV2QrSchema } from '../../src/lib/mobile/v2'
import {
  MOBILE_GATEWAY_PORT,
  type MobileAccessEditorGrant,
  type MobileAccessPairing,
  type MobileAccessSettings,
  type MobileAccessStatus,
  mobileAccessEditorGrantSchema,
  mobileAccessEditorResetSchema,
  mobileAccessPairingRequestSchema,
  mobileAccessPairingSchema,
  mobileAccessRevokeSchema,
  mobileAccessSettingsSchema,
  mobileAccessStatusSchema,
} from '../../src/lib/mobileAccess'
import { isOptionalMobileScope } from './scopePolicy'
import type { MobileDevice, MobileStore } from './store'
import { verifiedTailscaleAddresses } from './tailscale'

interface GatewayControl {
  start(address: string, port: number): Promise<void> | void
  stop(): void
  destroy?(): void
  isRunning?(): boolean
  createPairing(address: string, port: number): Promise<{ payload: string; qrDataUrl: string }>
  createPairingV2?(address: string, port: number): Promise<{ payload: string; qrDataUrl: string }>
  closeDevice(deviceId: string): void
}

interface MobileAccessDeps {
  gateway: GatewayControl
  store: Pick<MobileStore, 'listDevices' | 'revoke'>
  getPref: (key: string) => string | null
  setPref: (key: string, value: string) => void
  listAddresses?: () => string[]
  denyApprovalsForDevice?: (deviceId: string) => void
  denyApprovalV2ForDevice?: (deviceId: string) => void
  clearScopeUpgradesForDevice?: (deviceId: string) => void
  clearAttachmentsForDevice?: (deviceId: string) => void
  clearWorkspaceStateForDevice?: (deviceId: string) => void
  issueEditorGrant?: (deviceId: string, grant: MobileAccessEditorGrant['bundle']) => void
  removeEditorGrant?: (deviceId: string) => void
  resetEditorGrantKey?: (deviceId: string) => void
  confirmEditorGrant?: (device: MobileDevice, grant: MobileAccessEditorGrant) => Promise<boolean>
}

export interface MobileAccessApi {
  status(): MobileAccessStatus
  setSettings(raw: unknown): Promise<MobileAccessStatus>
  createPairing(version?: 1 | 2): Promise<MobileAccessPairing>
  revoke(raw: unknown): MobileAccessStatus
  issueEditorGrant(raw: unknown): Promise<MobileAccessStatus>
  removeEditorGrant(raw: unknown): MobileAccessStatus
  resetEditorGrantKey(raw: unknown): MobileAccessStatus
}

function safeError(error: unknown): string {
  const message = error instanceof Error ? error.message : 'Mobile gateway unavailable.'
  return message.replace(/[\r\n]/g, ' ').slice(0, 256)
}

function deviceSummary(device: MobileDevice) {
  return {
    deviceId: device.deviceId,
    displayName: device.displayName.slice(0, 128),
    revoked: device.revoked,
    lastSeenAt: device.lastSeenAt,
    editorScopes: device.scopes.filter(isOptionalMobileScope),
  }
}

export class MobileAccessService implements MobileAccessApi {
  private lastError: string | null = null
  private readonly listAddresses: () => string[]

  constructor(private readonly deps: MobileAccessDeps) {
    this.listAddresses = deps.listAddresses ?? verifiedTailscaleAddresses
  }

  status(): MobileAccessStatus {
    const addresses = this.listAddresses()
    const configuredAddress = this.deps.getPref('mobile.address')
    const address =
      configuredAddress && addresses.includes(configuredAddress) ? configuredAddress : null
    const enabled = this.deps.getPref('mobile.enabled') === 'true'
    return mobileAccessStatusSchema.parse({
      enabled,
      running: this.isRunning(),
      address: address && address.length <= 128 ? address : null,
      addresses,
      port: MOBILE_GATEWAY_PORT,
      lastError: this.lastError,
      devices: this.deps.store.listDevices().slice(0, 5).map(deviceSummary),
    })
  }

  async setSettings(raw: unknown): Promise<MobileAccessStatus> {
    const settings = mobileAccessSettingsSchema.parse(raw)
    if (!settings.enabled) {
      this.deps.gateway.stop()
      this.deps.setPref('mobile.enabled', 'false')
      this.lastError = null
      return this.status()
    }
    if (!settings.address || !this.listAddresses().includes(settings.address))
      throw new Error('Select a verified local Tailscale address before enabling Mobile Access.')

    this.deps.gateway.stop()
    try {
      await this.deps.gateway.start(settings.address, MOBILE_GATEWAY_PORT)
      this.deps.setPref('mobile.address', settings.address)
      this.deps.setPref('mobile.enabled', 'true')
      this.lastError = null
      return this.status()
    } catch (error) {
      this.lastError = safeError(error)
      throw new Error(this.lastError)
    }
  }

  async startFromPrefs(): Promise<MobileAccessStatus> {
    const settings: MobileAccessSettings = {
      enabled: this.deps.getPref('mobile.enabled') === 'true',
      address: this.deps.getPref('mobile.address'),
    }
    if (!settings.enabled) return this.status()
    return this.setSettings(settings)
  }

  async createPairing(version = 1): Promise<MobileAccessPairing> {
    const requested = mobileAccessPairingRequestSchema.parse({ version })
    const current = this.status()
    if (!current.enabled || !current.running || !current.address)
      throw new Error('Enable Mobile Access before generating a pairing code.')
    const result =
      requested.version === 2
        ? await this.deps.gateway.createPairingV2?.(current.address, MOBILE_GATEWAY_PORT)
        : await this.deps.gateway.createPairing(current.address, MOBILE_GATEWAY_PORT)
    if (!result) throw new Error('Confirmed v2 pairing is unavailable.')
    const rawPayload: unknown = JSON.parse(result.payload)
    const payload =
      requested.version === 2
        ? mobileV2QrSchema.parse(rawPayload)
        : mobileQrSchema.parse(rawPayload)
    const qr = mobileAccessPairingSchema.parse({
      ...result,
      endpoint: payload.endpoint,
      expiresAt: payload.expiresAt,
    })
    return qr
  }

  revoke(raw: unknown): MobileAccessStatus {
    const { deviceId } = mobileAccessRevokeSchema.parse(raw)
    this.deps.store.revoke(deviceId)
    this.deps.gateway.closeDevice(deviceId)
    this.deps.denyApprovalsForDevice?.(deviceId)
    this.deps.denyApprovalV2ForDevice?.(deviceId)
    this.deps.clearScopeUpgradesForDevice?.(deviceId)
    this.deps.clearAttachmentsForDevice?.(deviceId)
    this.deps.clearWorkspaceStateForDevice?.(deviceId)
    return this.status()
  }

  async issueEditorGrant(raw: unknown): Promise<MobileAccessStatus> {
    const grant = mobileAccessEditorGrantSchema.parse(raw)
    const device = this.deps.store
      .listDevices()
      .find((candidate) => candidate.deviceId === grant.deviceId)
    if (!device || device.revoked) throw new Error('This paired device is no longer available.')
    if (!this.deps.issueEditorGrant) throw new Error('Editor grants are unavailable.')
    const confirmed = this.deps.confirmEditorGrant
      ? await this.deps.confirmEditorGrant(device, grant)
      : false
    if (!confirmed) throw new Error('Editor access was not granted.')
    this.deps.issueEditorGrant(device.deviceId, grant.bundle)
    return this.status()
  }

  removeEditorGrant(raw: unknown): MobileAccessStatus {
    const { deviceId } = mobileAccessEditorResetSchema.parse(raw)
    if (!this.deps.removeEditorGrant) throw new Error('Editor grants are unavailable.')
    this.deps.removeEditorGrant(deviceId)
    this.deps.gateway.closeDevice(deviceId)
    this.deps.clearWorkspaceStateForDevice?.(deviceId)
    return this.status()
  }

  resetEditorGrantKey(raw: unknown): MobileAccessStatus {
    const { deviceId } = mobileAccessEditorResetSchema.parse(raw)
    if (!this.deps.resetEditorGrantKey) throw new Error('Editor grants are unavailable.')
    this.deps.resetEditorGrantKey(deviceId)
    this.deps.gateway.closeDevice(deviceId)
    this.deps.clearWorkspaceStateForDevice?.(deviceId)
    return this.status()
  }

  stop(): void {
    this.deps.gateway.stop()
  }

  destroy(): void {
    this.deps.gateway.destroy?.()
    if (!this.deps.gateway.destroy) this.deps.gateway.stop()
  }

  private isRunning(): boolean {
    return this.deps.gateway.isRunning?.() ?? false
  }
}

export type { MobileAccessDeps }
