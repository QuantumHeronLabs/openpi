import { createHash, createSign, generateKeyPairSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { MobileApprovalV2Broker } from '../electron/mobile/approvalBroker'
import {
  canonicalApprovalV2Challenge,
  MobileApprovalV2Authority,
} from '../electron/mobile/approvalV2'
import type { MobilePresence } from '../electron/mobile/presence'
import type { MobileStore } from '../electron/mobile/store'

const serverInstanceId = '11111111-1111-4111-8111-111111111111'
const hostId = '22222222-2222-4222-8222-222222222222'
const projectId = '33333333-3333-4333-8333-333333333333'
const threadId = '44444444-4444-4444-8444-444444444444'
const connectionId = 'server-connection-1'

function authorityFixture() {
  const deviceId = '55555555-5555-4555-8555-555555555555'
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const encoded = Buffer.from(publicKey.export({ format: 'der', type: 'spki' }))
  const keyId = createHash('sha256').update(encoded).digest('hex').slice(0, 24)
  let presence: MobilePresence | null = {
    connectionId,
    projectId,
    threadId,
    surface: 'thread',
    sequence: 1,
    updatedAt: 1_000,
  }
  const store = {
    scopes: {
      getDevice: (requested: string) =>
        requested === deviceId
          ? {
              deviceId,
              displayName: 'Phone',
              scopes: ['threads:read', 'workspace:write', 'git:commit', 'approvals:v2'],
              revoked: false,
              lastSeenAt: null,
            }
          : null,
      getKey: (requested: string) =>
        requested === deviceId
          ? { keyId, publicKey: encoded.toString('base64'), registeredAt: 'now' }
          : null,
    },
  } as unknown as MobileStore
  const broker = new MobileApprovalV2Broker()
  const authority = new MobileApprovalV2Authority(
    store,
    broker,
    serverInstanceId,
    hostId,
    (_deviceId, requestedConnectionId) => (requestedConnectionId === connectionId ? presence : null)
  )
  return {
    authority,
    broker,
    deviceId,
    connectionId,
    keyId,
    privateKey,
    setPresence: (next: MobilePresence | null) => {
      presence = next
    },
  }
}

function sign(
  privateKey: ReturnType<typeof generateKeyPairSync>['privateKey'],
  challenge: Parameters<typeof canonicalApprovalV2Challenge>[0]
): string {
  const signer = createSign('sha256')
  signer.update(canonicalApprovalV2Challenge(challenge))
  signer.end()
  return signer.sign(privateKey).toString('base64')
}

function pendingApproval(
  broker: MobileApprovalV2Broker,
  operationKind: 'git.commit' | 'workspace.file.save'
) {
  return broker.start({
    projectId,
    threadId,
    origin: 'desktop',
    epoch: 3,
    revision: 8,
    operationKind,
    operationHash: operationKind === 'git.commit' ? 'a'.repeat(64) : 'b'.repeat(64),
    isCurrent: () => true,
  })
}

function pendingGitChangesCommit(broker: MobileApprovalV2Broker) {
  return broker.start({
    projectId,
    threadId: null,
    origin: 'mobile',
    epoch: 0,
    revision: 0,
    operationKind: 'git.commit',
    operationHash: 'c'.repeat(64),
    isCurrent: () => true,
  })
}

describe('MobileApprovalV2Broker', () => {
  it('does not settle an otherwise-identical operation from another origin', async () => {
    const broker = new MobileApprovalV2Broker()
    const pending = pendingApproval(broker, 'git.commit')
    const expected = {
      projectId,
      threadId,
      epoch: 3,
      revision: 8,
      operationKind: 'git.commit' as const,
      operationHash: 'a'.repeat(64),
    }

    expect(broker.resolve(pending.approvalId, { ...expected, origin: 'agent' }, 'approve')).toBe(
      false
    )
    expect(broker.resolve(pending.approvalId, { ...expected, origin: 'desktop' }, 'approve')).toBe(
      true
    )
    await expect(pending.decision).resolves.toBe('approve')
  })
})

describe('MobileApprovalV2Authority', () => {
  it('accepts the real mobile Git-Changes commit approval shape', async () => {
    const { authority, broker, deviceId, connectionId, keyId, privateKey, setPresence } =
      authorityFixture()
    setPresence({
      connectionId,
      projectId,
      threadId: null,
      surface: 'git_changes',
      sequence: 2,
      updatedAt: 1_000,
    })
    const pending = pendingGitChangesCommit(broker)
    const challenge = authority.challenge(
      deviceId,
      connectionId,
      { approvalId: pending.approvalId, decision: 'approve' },
      1_000
    )
    expect(challenge).toMatchObject({
      approvalId: pending.approvalId,
      origin: 'mobile',
      threadId: null,
      surface: 'git_changes',
      operationKind: 'git.commit',
    })
    expect(
      authority.resolve(
        deviceId,
        connectionId,
        { challengeId: challenge.challengeId, keyId, signature: sign(privateKey, challenge) },
        1_001
      )
    ).toMatchObject({ accepted: true, approvalId: pending.approvalId })
    await expect(pending.decision).resolves.toBe('approve')
  })

  it('settles only the exact current pending operation once', async () => {
    const { authority, broker, deviceId, keyId, privateKey } = authorityFixture()
    const pending = pendingApproval(broker, 'git.commit')
    const challenge = authority.challenge(
      deviceId,
      connectionId,
      { approvalId: pending.approvalId, decision: 'approve' },
      1_000
    )
    const input = {
      challengeId: challenge.challengeId,
      keyId,
      signature: sign(privateKey, challenge),
    }
    expect(authority.resolve(deviceId, connectionId, input, 1_001)).toEqual({
      accepted: true,
      approvalId: challenge.approvalId,
      decision: 'approve',
    })
    await expect(pending.decision).resolves.toBe('approve')
    expect(() => authority.resolve(deviceId, connectionId, input, 1_002)).toThrow('no longer valid')
  })

  it('invalidates a challenge when the visible mobile context changes', () => {
    const { authority, broker, deviceId, keyId, privateKey, setPresence } = authorityFixture()
    const pending = pendingApproval(broker, 'workspace.file.save')
    const challenge = authority.challenge(
      deviceId,
      connectionId,
      { approvalId: pending.approvalId, decision: 'approve' },
      1_000
    )
    setPresence({
      connectionId,
      projectId,
      threadId: null,
      surface: 'project_chats',
      sequence: 2,
      updatedAt: 1_001,
    })
    expect(() =>
      authority.resolve(
        deviceId,
        connectionId,
        { challengeId: challenge.challengeId, keyId, signature: sign(privateKey, challenge) },
        1_002
      )
    ).toThrow('context changed')
    expect(broker.cancel(pending.approvalId)).toBe(true)
  })

  it('hides pending approvals from unsupported visible surfaces', () => {
    const { authority, broker, deviceId, setPresence } = authorityFixture()
    const pending = pendingApproval(broker, 'git.commit')
    setPresence({
      connectionId,
      projectId,
      threadId,
      surface: 'inbox',
      sequence: 2,
      updatedAt: 1_001,
    })
    expect(authority.list(deviceId, connectionId)).toEqual([])
    expect(() =>
      authority.challenge(
        deviceId,
        connectionId,
        { approvalId: pending.approvalId, decision: 'approve' },
        1_001
      )
    ).toThrow('no longer available')
    broker.cancel(pending.approvalId)
  })

  it('binds a challenge to the connection that proved the visible context', () => {
    const { authority, broker, deviceId, keyId, privateKey } = authorityFixture()
    const pending = pendingApproval(broker, 'git.commit')
    const challenge = authority.challenge(
      deviceId,
      connectionId,
      { approvalId: pending.approvalId, decision: 'approve' },
      1_000
    )
    const input = {
      challengeId: challenge.challengeId,
      keyId,
      signature: sign(privateKey, challenge),
    }
    expect(() => authority.resolve(deviceId, 'other-connection', input, 1_001)).toThrow(
      'another connection'
    )
    authority.invalidateConnection(deviceId, connectionId)
    expect(() => authority.resolve(deviceId, connectionId, input, 1_002)).toThrow('no longer valid')
    expect(broker.cancel(pending.approvalId)).toBe(true)
  })
})
