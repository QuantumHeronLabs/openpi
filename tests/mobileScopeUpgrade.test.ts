import { createHash, createSign, generateKeyPairSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  canonicalScopeUpgradeOffer,
  MobileScopeUpgradeAuthority,
} from '../electron/mobile/scopeUpgrade'
import type { MobileStore } from '../electron/mobile/store'
import type { MobileOptionalScope } from '../src/lib/mobile/v2Scopes'

const deviceId = '11111111-1111-4111-8111-111111111111'
const serverInstanceId = '22222222-2222-4222-8222-222222222222'
const hostId = '33333333-3333-4333-8333-333333333333'

interface FakeDevice {
  deviceId: string
  displayName: string
  scopes: string[]
  revoked: boolean
  lastSeenAt: string | null
}

function fakeStore(initialScopes = ['threads:read', 'future:rollback']): {
  store: MobileStore
  device: FakeDevice
  privateKey: ReturnType<typeof generateKeyPairSync>['privateKey']
  editorKey: { keyId: string; publicKey: string }
} {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const encoded = Buffer.from(publicKey.export({ format: 'der', type: 'spki' }))
  const keyId = createHash('sha256').update(encoded).digest('hex').slice(0, 24)
  const device: FakeDevice = {
    deviceId,
    displayName: 'Phone',
    scopes: [...initialScopes],
    revoked: false,
    lastSeenAt: null,
  }
  let scopeKey: { keyId: string; publicKey: string; registeredAt: string } | null = null
  const store = {
    getApprovalKey: () => ({ keyId: 'legacy-v1-key', publicKey: 'legacy', registeredAt: 'now' }),
    scopes: {
      getDevice: () => ({ ...device, scopes: [...device.scopes] }),
      getKey: () => (scopeKey ? { ...scopeKey } : null),
      registerKey: (_id: string, nextKeyId: string, publicKey: string) => {
        scopeKey = { keyId: nextKeyId, publicKey, registeredAt: 'now' }
        return { deviceId, ...scopeKey }
      },
      grantOptionalScopes: (_id: string, additions: readonly MobileOptionalScope[]) => {
        device.scopes = [...new Set([...device.scopes, ...additions])]
        return { ...device, scopes: [...device.scopes] }
      },
      setOptionalScopes: (_id: string, enabled: readonly MobileOptionalScope[]) => {
        device.scopes = [
          ...device.scopes.filter(
            (scope) =>
              ![
                'workspace:read',
                'workspace:write',
                'git:read',
                'git:stage',
                'git:commit',
                'approvals:v2',
              ].includes(scope)
          ),
          ...enabled,
        ]
        return { ...device, scopes: [...device.scopes] }
      },
    },
  } as unknown as MobileStore
  return { store, device, privateKey, editorKey: { keyId, publicKey: encoded.toString('base64') } }
}

function signature(
  privateKey: ReturnType<typeof generateKeyPairSync>['privateKey'],
  offer: Parameters<typeof canonicalScopeUpgradeOffer>[0]
): string {
  const signer = createSign('sha256')
  signer.update(canonicalScopeUpgradeOffer(offer))
  signer.end()
  return signer.sign(privateKey).toString('base64')
}

describe('MobileScopeUpgradeAuthority', () => {
  it('requires Desktop-issued enrollment before registering an editor key', () => {
    const { store, device, privateKey, editorKey } = fakeStore()
    const authority = new MobileScopeUpgradeAuthority(store, serverInstanceId, hostId)
    expect(() =>
      authority.registerKey(device, {
        enrollmentId: '44444444-4444-4444-8444-444444444444',
        nonce: 'A'.repeat(32),
        ...editorKey,
      })
    ).toThrow('Desktop must authorize')
    expect(store.getApprovalKey(deviceId)?.keyId).toBe('legacy-v1-key')
    expect(privateKey.type).toBe('private')
  })

  it('keeps legacy pairing baseline-only until the device signs an expiring offer', () => {
    const { store, device, privateKey, editorKey } = fakeStore()
    const authority = new MobileScopeUpgradeAuthority(store, serverInstanceId, hostId)
    const issued = authority.issue(deviceId, ['workspace:read', 'git:read'], 1_000)
    expect(issued.kind).toBe('enrollment')
    if (issued.kind !== 'enrollment') throw new Error('expected enrollment')
    const registered = authority.registerKey(
      device,
      {
        enrollmentId: issued.enrollment.enrollmentId,
        nonce: issued.enrollment.nonce,
        ...editorKey,
      },
      1_000
    )
    expect(registered.kind).toBe('offer')
    if (registered.kind !== 'offer') throw new Error('expected offer')
    const offer = registered.offer
    expect(device.scopes).toEqual(['threads:read', 'future:rollback'])
    expect(offer).toMatchObject({ serverInstanceId, hostId, deviceId })

    const result = authority.confirm(
      device,
      {
        offerId: offer.offerId,
        nonce: offer.nonce,
        keyId: offer.keyId,
        signature: signature(privateKey, offer),
      },
      1_001
    )
    expect(result.scopes).toEqual(['threads:read', 'future:rollback', 'workspace:read', 'git:read'])
    expect(() =>
      authority.confirm(
        device,
        {
          offerId: offer.offerId,
          nonce: offer.nonce,
          keyId: offer.keyId,
          signature: signature(privateKey, offer),
        },
        1_002
      )
    ).toThrow('no longer valid')
  })

  it('does not consume a valid offer after a tampered signature and supports downgrade', () => {
    const { store, device, privateKey, editorKey } = fakeStore()
    const authority = new MobileScopeUpgradeAuthority(store, serverInstanceId, hostId)
    const issued = authority.issue(deviceId, ['workspace:read', 'workspace:write'], 1_000)
    if (issued.kind !== 'enrollment') throw new Error('expected enrollment')
    const registered = authority.registerKey(
      device,
      {
        enrollmentId: issued.enrollment.enrollmentId,
        nonce: issued.enrollment.nonce,
        ...editorKey,
      },
      1_000
    )
    if (registered.kind !== 'offer') throw new Error('expected offer')
    const offer = registered.offer
    const input = {
      offerId: offer.offerId,
      nonce: offer.nonce,
      keyId: offer.keyId,
      signature: 'invalid',
    }
    expect(() => authority.confirm(device, input, 1_001)).toThrow('signature is invalid')
    expect(
      authority.confirm(device, { ...input, signature: signature(privateKey, offer) }, 1_002).scopes
    ).toContain('workspace:write')
    expect(authority.setOptionalScopes(deviceId, ['workspace:read']).scopes).toEqual([
      'threads:read',
      'future:rollback',
      'workspace:read',
    ])
  })

  it('requires Desktop reset before replacing an enrolled approval-v2 key', () => {
    const { store, device, editorKey } = fakeStore()
    const authority = new MobileScopeUpgradeAuthority(store, serverInstanceId, hostId)
    const issued = authority.issue(deviceId, ['workspace:read'], 1_000)
    if (issued.kind !== 'enrollment') throw new Error('expected enrollment')
    authority.registerKey(
      device,
      {
        enrollmentId: issued.enrollment.enrollmentId,
        nonce: issued.enrollment.nonce,
        ...editorKey,
      },
      1_000
    )
    const next = fakeStore().editorKey
    expect(() =>
      authority.registerKey(device, {
        enrollmentId: '55555555-5555-4555-8555-555555555555',
        nonce: 'B'.repeat(32),
        ...next,
      })
    ).toThrow('Desktop must authorize')
  })
})
