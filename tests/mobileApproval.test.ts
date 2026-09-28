import { createHash, createSign, generateKeyPairSync } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import {
  MOBILE_APPROVAL_TTL_MS,
  MobileApprovalAuthority,
  MobileApprovalQueue,
} from '../electron/mobile/approval'
import { remoteOperationHash } from '../electron/mobile/policy'
import type { MobileStore } from '../electron/mobile/store'
import type { RemotePolicyRequest } from '../electron/pi/sidecarTypes'

const request: RemotePolicyRequest = {
  requestId: '11111111-1111-4111-8111-111111111111',
  context: {
    origin: 'mobile',
    deviceId: '22222222-2222-4222-8222-222222222222',
    requestId: '11111111-1111-4111-8111-111111111111',
    threadId: '33333333-3333-4333-8333-333333333333',
    epoch: 4,
    mode: 'ask',
    workspaceTrusted: true,
  },
  toolName: 'bash',
  toolCallId: 'tool-1',
  operationHash: remoteOperationHash('bash', { command: 'npm test' }),
  reason: 'Needs desktop approval.',
  input: { command: 'npm test' },
}

describe('MobileApprovalQueue', () => {
  it('keeps approval metadata safe and resolves only with the matching operation hash', async () => {
    const queue = new MobileApprovalQueue()
    const result = queue.request(request)
    const item = queue.listPending()[0]
    expect(item).toMatchObject({
      deviceId: request.context.deviceId,
      threadId: request.context.threadId,
      toolName: 'bash',
      operationHash: request.operationHash,
      state: 'pending',
    })
    expect(queue.approve(item?.approvalId ?? '', 'wrong')).toBe(false)
    expect(queue.approve(item?.approvalId ?? '', request.operationHash)).toBe(true)
    await expect(result).resolves.toBe(true)
    expect(queue.listPending()).toHaveLength(0)
  })

  it('denies pending approvals when a device is revoked', async () => {
    const queue = new MobileApprovalQueue()
    const result = queue.request(request)
    expect(queue.denyDevice(request.context.deviceId)).toBe(1)
    await expect(result).resolves.toBe(false)
  })

  it('expires approvals after the bounded lifetime', async () => {
    vi.useFakeTimers()
    try {
      const queue = new MobileApprovalQueue()
      const result = queue.request(request)
      vi.advanceTimersByTime(MOBILE_APPROVAL_TTL_MS)
      await expect(result).resolves.toBe(false)
      expect(queue.listPending()).toHaveLength(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('binds global resume to a single-use signed control challenge', () => {
    const queue = new MobileApprovalQueue()
    const deviceId = request.context.deviceId
    const registered = new Map<string, { keyId: string; publicKey: string; registeredAt: string }>()
    const store = {
      registerApprovalKey: (keyDeviceId: string, keyId: string, publicKey: string) => {
        const key = { keyId, publicKey, registeredAt: new Date().toISOString() }
        registered.set(keyDeviceId, key)
        return key
      },
      getApprovalKey: (keyDeviceId: string) => registered.get(keyDeviceId) ?? null,
    } as unknown as MobileStore
    const authority = new MobileApprovalAuthority(
      store,
      queue,
      '44444444-4444-4444-8444-444444444444'
    )
    const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
    const publicKeyDer = publicKey.export({ format: 'der', type: 'spki' })
    const publicKeyBase64 = Buffer.from(publicKeyDer).toString('base64')
    const keyId = createHash('sha256').update(publicKeyDer).digest('hex').slice(0, 24)
    authority.registerKey(deviceId, keyId, publicKeyBase64)
    const challenge = authority.challengeControlResume(deviceId, 7, 1_000)
    const canonical = [
      'openpi-approval-v1',
      challenge.serverInstanceId,
      challenge.deviceId,
      challenge.challengeId,
      challenge.approvalId,
      challenge.operationHash,
      challenge.decision,
      String(challenge.epoch),
      challenge.expiresAt,
    ].join('|')
    const signer = createSign('sha256')
    signer.update(canonical)
    signer.end()
    const signature = signer.sign(privateKey).toString('base64')
    const input = {
      challengeId: challenge.challengeId,
      approvalId: challenge.approvalId,
      operationHash: challenge.operationHash,
      keyId,
      signature,
    }
    expect(authority.resolveControlResume(deviceId, input, 7, 1_001)).toEqual({ accepted: true })
    expect(() => authority.resolveControlResume(deviceId, input, 7, 1_002)).toThrow('already used')
  })
})
