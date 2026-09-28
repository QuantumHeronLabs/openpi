import { createHash, createPublicKey, createVerify, randomBytes, randomUUID } from 'node:crypto'
import {
  type MobileOptionalScope,
  type MobileScopeUpgradeEnrollment,
  type MobileScopeUpgradeOffer,
  type MobileScopeUpgradePending,
  mobileScopeUpgradeEnrollmentSchema,
  mobileScopeUpgradeOfferSchema,
} from '../../src/lib/mobile/v2Scopes'
import { deterministicGatewayError } from './gatewayError'
import { isOptionalMobileScope } from './scopePolicy'
import type { MobileDevice, MobileStore } from './store'

const OFFER_TTL_MS = 2 * 60_000
const MAX_OFFERS = 256

interface PendingScopeOffer extends MobileScopeUpgradeOffer {
  used: boolean
}

interface PendingEnrollment extends MobileScopeUpgradeEnrollment {
  used: boolean
}

export interface ScopeUpgradeConfirmation {
  offerId: string
  nonce: string
  keyId: string
  signature: string
}

export interface ScopeUpgradeKeyEnrollment {
  enrollmentId: string
  nonce: string
  keyId: string
  publicKey: string
}

/** Main-owned signed optional-scope ceremony for an already paired device. */
export class MobileScopeUpgradeAuthority {
  private readonly offers = new Map<string, PendingScopeOffer>()
  private readonly enrollments = new Map<string, PendingEnrollment>()

  constructor(
    private readonly store: MobileStore,
    private readonly serverInstanceId: string,
    private readonly hostId: string
  ) {}

  registerKey(
    device: MobileDevice,
    input: ScopeUpgradeKeyEnrollment,
    now = Date.now()
  ): MobileScopeUpgradePending {
    const enrollment = this.enrollments.get(input.enrollmentId)
    if (
      !enrollment ||
      enrollment.used ||
      enrollment.deviceId !== device.deviceId ||
      enrollment.nonce !== input.nonce ||
      new Date(enrollment.expiresAt).getTime() <= now
    )
      throw deterministicGatewayError(
        'desktop_approval_required',
        'Desktop must authorize editor access before registering this key.'
      )
    const { keyId, publicKey } = input
    const encoded = Buffer.from(publicKey, 'base64')
    if (encoded.length < 32 || encoded.length > 2048)
      throw deterministicGatewayError('invalid_request', 'The editor approval key is invalid.')
    let parsed: ReturnType<typeof createPublicKey>
    try {
      parsed = createPublicKey({ key: encoded, format: 'der', type: 'spki' })
    } catch {
      throw deterministicGatewayError('invalid_request', 'The editor approval key is invalid.')
    }
    if (
      parsed.asymmetricKeyType !== 'ec' ||
      parsed.asymmetricKeyDetails?.namedCurve !== 'prime256v1'
    )
      throw deterministicGatewayError('invalid_request', 'The editor approval key is invalid.')
    const expectedKeyId = createHash('sha256').update(encoded).digest('hex').slice(0, 24)
    if (expectedKeyId !== keyId)
      throw deterministicGatewayError('invalid_request', 'The editor approval key is invalid.')
    const current = this.store.scopes.getKey(device.deviceId)
    if (current && (current.keyId !== keyId || current.publicKey !== publicKey))
      throw deterministicGatewayError(
        'desktop_approval_required',
        'Reset editor access on Desktop before registering a replacement key.'
      )
    this.store.scopes.registerKey(device.deviceId, keyId, publicKey)
    enrollment.used = true
    this.enrollments.delete(enrollment.enrollmentId)
    const offer = this.createOffer(device.deviceId, keyId, enrollment.scopes, now)
    return { kind: 'offer', offer }
  }

  /** Called only by an explicit Desktop UI/IPC intent, never by the phone. */
  issue(
    deviceId: string,
    requested: readonly MobileOptionalScope[],
    now = Date.now()
  ): MobileScopeUpgradePending {
    const current = this.store.scopes.getDevice(deviceId)
    if (!current || current.revoked)
      throw deterministicGatewayError('revoked', 'This device is no longer paired.')
    if (
      requested.length === 0 ||
      requested.some((scope) => !isOptionalMobileScope(scope)) ||
      new Set(requested).size !== requested.length
    )
      throw deterministicGatewayError('invalid_request', 'Requested editor scopes are invalid.')
    const additions = requested.filter((scope) => !current.scopes.includes(scope))
    if (additions.length === 0)
      throw deterministicGatewayError(
        'invalid_request',
        'The requested editor access is already active.'
      )
    this.invalidateDevice(deviceId)
    this.purge(now)
    const key = this.store.scopes.getKey(deviceId)
    if (key) return { kind: 'offer', offer: this.createOffer(deviceId, key.keyId, additions, now) }
    const issuedAt = new Date(now).toISOString()
    const enrollment = mobileScopeUpgradeEnrollmentSchema.parse({
      enrollmentId: randomUUID(),
      serverInstanceId: this.serverInstanceId,
      hostId: this.hostId,
      deviceId: current.deviceId,
      nonce: randomBytes(32).toString('base64url'),
      scopes: additions,
      issuedAt,
      expiresAt: new Date(now + OFFER_TTL_MS).toISOString(),
    })
    this.enrollments.set(enrollment.enrollmentId, { ...enrollment, used: false })
    this.trim()
    return { kind: 'enrollment', enrollment }
  }

  /** A paired phone can only retrieve its own Desktop-issued, unexpired offer. */
  pending(device: MobileDevice, now = Date.now()): MobileScopeUpgradePending {
    this.purge(now)
    for (const enrollment of this.enrollments.values()) {
      if (enrollment.deviceId === device.deviceId && !enrollment.used)
        return { kind: 'enrollment', enrollment: { ...enrollment } }
    }
    const key = this.store.scopes.getKey(device.deviceId)
    if (!key) return { kind: 'none' }
    for (const offer of this.offers.values()) {
      if (offer.deviceId === device.deviceId && !offer.used && offer.keyId === key.keyId)
        return { kind: 'offer', offer: { ...offer } }
    }
    return { kind: 'none' }
  }

  confirm(
    device: MobileDevice,
    input: ScopeUpgradeConfirmation,
    now = Date.now()
  ): { scopes: string[] } {
    const offer = this.offers.get(input.offerId)
    if (!offer || offer.used)
      throw deterministicGatewayError(
        'invalid_request',
        'This editor access request is no longer valid.'
      )
    if (new Date(offer.expiresAt).getTime() <= now) {
      this.offers.delete(offer.offerId)
      throw deterministicGatewayError('invalid_request', 'This editor access request has expired.')
    }
    if (
      offer.deviceId !== device.deviceId ||
      offer.nonce !== input.nonce ||
      offer.keyId !== input.keyId
    )
      throw deterministicGatewayError('invalid_request', 'This editor access request is invalid.')
    const key = this.store.scopes.getKey(device.deviceId)
    if (!key || key.keyId !== offer.keyId)
      throw deterministicGatewayError(
        'invalid_request',
        'The device approval key changed. Request access again.'
      )
    if (!verifySignature(key.publicKey, canonicalScopeUpgradeOffer(offer), input.signature))
      throw deterministicGatewayError('invalid_request', 'The editor access signature is invalid.')
    offer.used = true
    const updated = this.store.scopes.grantOptionalScopes(device.deviceId, offer.scopes)
    return { scopes: updated.scopes }
  }

  setOptionalScopes(
    deviceId: string,
    scopes: readonly MobileOptionalScope[]
  ): { scopes: string[] } {
    return { scopes: this.store.scopes.setOptionalScopes(deviceId, scopes).scopes }
  }

  /** Explicit Desktop reauthorization path for a lost/replaced Android Keystore key. */
  reset(deviceId: string): { scopes: string[] } {
    this.invalidateDevice(deviceId)
    const updated = this.store.scopes.setOptionalScopes(deviceId, [])
    this.store.scopes.clearKey(deviceId)
    return { scopes: updated.scopes }
  }

  invalidateDevice(deviceId: string): void {
    for (const [offerId, offer] of this.offers) {
      if (offer.deviceId === deviceId) this.offers.delete(offerId)
    }
    for (const [enrollmentId, enrollment] of this.enrollments) {
      if (enrollment.deviceId === deviceId) this.enrollments.delete(enrollmentId)
    }
  }

  private purge(now: number): void {
    for (const [offerId, offer] of this.offers) {
      if (offer.used || new Date(offer.expiresAt).getTime() <= now) this.offers.delete(offerId)
    }
    for (const [enrollmentId, enrollment] of this.enrollments) {
      if (enrollment.used || new Date(enrollment.expiresAt).getTime() <= now)
        this.enrollments.delete(enrollmentId)
    }
  }

  private createOffer(
    deviceId: string,
    keyId: string,
    scopes: readonly MobileOptionalScope[],
    now: number
  ): MobileScopeUpgradeOffer {
    const issuedAt = new Date(now).toISOString()
    const offer = mobileScopeUpgradeOfferSchema.parse({
      offerId: randomUUID(),
      serverInstanceId: this.serverInstanceId,
      hostId: this.hostId,
      deviceId,
      nonce: randomBytes(32).toString('base64url'),
      keyId,
      scopes,
      issuedAt,
      expiresAt: new Date(now + OFFER_TTL_MS).toISOString(),
    })
    this.offers.set(offer.offerId, { ...offer, used: false })
    this.trim()
    return offer
  }

  private trim(): void {
    while (this.offers.size > MAX_OFFERS) this.offers.delete(this.offers.keys().next().value ?? '')
    while (this.enrollments.size > MAX_OFFERS)
      this.enrollments.delete(this.enrollments.keys().next().value ?? '')
  }
}

export function canonicalScopeUpgradeOffer(offer: MobileScopeUpgradeOffer): Buffer {
  return Buffer.from(
    [
      'openpi-mobile-scope-upgrade-v1',
      offer.serverInstanceId,
      offer.hostId,
      offer.deviceId,
      offer.offerId,
      offer.nonce,
      offer.keyId,
      offer.scopes.join(','),
      offer.issuedAt,
      offer.expiresAt,
    ].join('|'),
    'utf8'
  )
}

function verifySignature(publicKey: string, data: Buffer, signature: string): boolean {
  try {
    const verify = createVerify('sha256')
    verify.update(data)
    verify.end()
    return verify.verify(
      { key: Buffer.from(publicKey, 'base64'), format: 'der', type: 'spki' },
      Buffer.from(signature, 'base64')
    )
  } catch {
    return false
  }
}
