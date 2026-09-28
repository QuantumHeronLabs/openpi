import { createVerify, randomUUID } from 'node:crypto'
import {
  type MobileApprovalV2Challenge,
  mobileApprovalV2ChallengeSchema,
} from '../../src/lib/mobile/v2Scopes'
import type {
  MobileApprovalV2Broker,
  MobileApprovalV2Decision,
  MobileApprovalV2Pending,
} from './approvalBroker'
import { approvalV2Policy } from './approvalPolicy'
import { deterministicGatewayError } from './gatewayError'
import type { MobilePresence } from './presence'
import type { MobileStore } from './store'

const CHALLENGE_TTL_MS = 60_000
const MAX_CHALLENGES = 256

interface PendingChallenge extends MobileApprovalV2Challenge {
  connectionId: string
  used: boolean
}

export interface MobileApprovalV2ChallengeRequest {
  approvalId: string
  decision: MobileApprovalV2Decision
}

export interface MobileApprovalV2Resolution {
  challengeId: string
  keyId: string
  signature: string
}

/**
 * Cryptographic gateway for a main-owned pending-operation broker. Challenges
 * are created only after the broker rechecks the operation and current mobile
 * context; resolution rechecks them once more before settling the operation.
 */
export class MobileApprovalV2Authority {
  private readonly challenges = new Map<string, PendingChallenge>()

  constructor(
    private readonly store: MobileStore,
    private readonly broker: MobileApprovalV2Broker,
    private readonly serverInstanceId: string,
    private readonly hostId: string,
    private readonly currentPresence: (
      deviceId: string,
      connectionId: string
    ) => MobilePresence | null
  ) {}

  list(deviceId: string, connectionId: string): MobileApprovalV2Pending[] {
    return this.broker.list().filter((item) => this.canView(deviceId, connectionId, item))
  }

  challenge(
    deviceId: string,
    connectionId: string,
    input: MobileApprovalV2ChallengeRequest,
    now = Date.now()
  ): MobileApprovalV2Challenge {
    const item = this.broker.get(input.approvalId, now)
    if (!item || !this.canView(deviceId, connectionId, item))
      throw deterministicGatewayError('invalid_request', 'This approval is no longer available.')
    const key = this.store.scopes.getKey(deviceId)
    const presence = this.currentPresence(deviceId, connectionId)
    if (!key || !presence)
      throw deterministicGatewayError('scope_denied', 'Approval access is no longer available.')
    const challenge = mobileApprovalV2ChallengeSchema.parse({
      challengeId: randomUUID(),
      approvalId: item.approvalId,
      serverInstanceId: this.serverInstanceId,
      hostId: this.hostId,
      deviceId,
      keyId: key.keyId,
      projectId: item.projectId,
      threadId: item.threadId,
      surface: presence.surface,
      origin: item.origin,
      epoch: item.epoch,
      revision: item.revision,
      operationKind: item.operationKind,
      operationHash: item.operationHash,
      decision: input.decision,
      issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + CHALLENGE_TTL_MS).toISOString(),
    })
    this.purge(now)
    this.challenges.set(challenge.challengeId, { ...challenge, connectionId, used: false })
    while (this.challenges.size > MAX_CHALLENGES)
      this.challenges.delete(this.challenges.keys().next().value ?? '')
    return challenge
  }

  resolve(
    deviceId: string,
    connectionId: string,
    input: MobileApprovalV2Resolution,
    now = Date.now()
  ): { accepted: true; approvalId: string; decision: MobileApprovalV2Decision } {
    const challenge = this.challenges.get(input.challengeId)
    if (!challenge || challenge.used)
      throw deterministicGatewayError(
        'invalid_request',
        'This approval challenge is no longer valid.'
      )
    if (challenge.deviceId !== deviceId)
      throw deterministicGatewayError(
        'invalid_request',
        'This approval challenge belongs to another device.'
      )
    if (challenge.connectionId !== connectionId)
      throw deterministicGatewayError(
        'invalid_request',
        'This approval challenge belongs to another connection.'
      )
    if (new Date(challenge.expiresAt).getTime() <= now) {
      this.challenges.delete(challenge.challengeId)
      throw deterministicGatewayError('invalid_request', 'This approval challenge has expired.')
    }
    const key = this.store.scopes.getKey(deviceId)
    if (!key || key.keyId !== challenge.keyId || input.keyId !== challenge.keyId) {
      challenge.used = true
      throw deterministicGatewayError('invalid_request', 'The device approval key changed.')
    }
    if (
      !this.canView(deviceId, connectionId, {
        ...challenge,
        allowedSurfaces: [challenge.surface],
      })
    ) {
      challenge.used = true
      throw deterministicGatewayError(
        'invalid_request',
        'The mobile context changed. Request approval again.'
      )
    }
    if (!verifySignature(key.publicKey, canonicalApprovalV2Challenge(challenge), input.signature))
      throw deterministicGatewayError('invalid_request', 'The approval signature is invalid.')
    challenge.used = true
    const accepted = this.broker.resolve(challenge.approvalId, challenge, challenge.decision, now)
    if (!accepted)
      throw deterministicGatewayError('invalid_request', 'This approval is no longer available.')
    this.invalidateApproval(challenge.approvalId)
    return { accepted: true, approvalId: challenge.approvalId, decision: challenge.decision }
  }

  invalidateDevice(deviceId: string): void {
    for (const challenge of this.challenges.values()) {
      if (challenge.deviceId === deviceId) challenge.used = true
    }
  }

  invalidateConnection(deviceId: string, connectionId: string): void {
    for (const challenge of this.challenges.values()) {
      if (challenge.deviceId === deviceId && challenge.connectionId === connectionId)
        challenge.used = true
    }
  }

  invalidateApproval(approvalId: string): void {
    for (const challenge of this.challenges.values()) {
      if (challenge.approvalId === approvalId) challenge.used = true
    }
  }

  private canView(
    deviceId: string,
    connectionId: string,
    item: Pick<
      MobileApprovalV2Pending,
      'projectId' | 'threadId' | 'operationKind' | 'allowedSurfaces'
    >
  ): boolean {
    const device = this.store.scopes.getDevice(deviceId)
    const policy = approvalV2Policy(item.operationKind)
    if (!device || device.revoked || !policy) return false
    if (!device.scopes.includes('approvals:v2') || !device.scopes.includes(policy.requiredScope))
      return false
    const presence = this.currentPresence(deviceId, connectionId)
    if (!presence || !item.allowedSurfaces.includes(presence.surface)) return false
    if (presence.surface === 'thread' && policy.threadRequiredOnThreadSurface && !item.threadId)
      return false
    return presence.projectId === item.projectId && presence.threadId === item.threadId
  }

  private purge(now: number): void {
    for (const [challengeId, challenge] of this.challenges) {
      if (challenge.used || new Date(challenge.expiresAt).getTime() <= now)
        this.challenges.delete(challengeId)
    }
  }
}

export function canonicalApprovalV2Challenge(challenge: MobileApprovalV2Challenge): Buffer {
  return Buffer.from(
    [
      'openpi-approval-v2',
      challenge.serverInstanceId,
      challenge.hostId,
      challenge.deviceId,
      challenge.keyId,
      challenge.challengeId,
      challenge.approvalId,
      challenge.origin,
      challenge.projectId,
      challenge.threadId ?? '',
      challenge.surface,
      String(challenge.epoch),
      String(challenge.revision),
      challenge.operationKind,
      challenge.operationHash,
      challenge.decision,
      challenge.issuedAt,
      challenge.expiresAt,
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
