import { createHash, createPublicKey, createVerify, randomUUID } from 'node:crypto'
import type { RemotePolicyRequest } from '../pi/sidecarTypes'
import type { MobileStore } from './store'

export type MobileApprovalState = 'pending' | 'approved' | 'denied' | 'expired'

export interface MobileApprovalItem {
  approvalId: string
  requestId: string
  deviceId: string
  threadId: string
  epoch: number
  toolName: string
  toolCallId: string
  operationHash: string
  reason: string
  createdAt: string
  expiresAt: string
  state: MobileApprovalState
}

type PendingApproval = {
  item: MobileApprovalItem
  resolve: (approved: boolean) => void
  timer: ReturnType<typeof setTimeout>
}

const APPROVAL_TTL_MS = 2 * 60_000
export const MOBILE_CONTROL_RESUME_APPROVAL_ID = '00000000-0000-4000-8000-000000000001'

/** Main-owned, process-scoped approval queue. Restarting Desktop denies all items. */
export class MobileApprovalQueue {
  private readonly pending = new Map<string, PendingApproval>()

  request(request: RemotePolicyRequest, now = Date.now()): Promise<boolean> {
    const approvalId = randomUUID()
    const createdAt = new Date(now)
    const expiresAt = new Date(now + APPROVAL_TTL_MS)
    const item: MobileApprovalItem = {
      approvalId,
      requestId: request.requestId,
      deviceId: request.context.deviceId,
      threadId: request.context.threadId,
      epoch: request.context.epoch,
      toolName: request.toolName.slice(0, 64),
      toolCallId: request.toolCallId.slice(0, 128),
      operationHash: request.operationHash,
      reason: request.reason.slice(0, 256),
      createdAt: createdAt.toISOString(),
      expiresAt: expiresAt.toISOString(),
      state: 'pending',
    }
    return new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => {
        const current = this.pending.get(approvalId)
        if (!current) return
        current.item.state = 'expired'
        this.pending.delete(approvalId)
        resolve(false)
      }, APPROVAL_TTL_MS)
      timer.unref?.()
      this.pending.set(approvalId, { item, resolve, timer })
    })
  }

  listPending(): MobileApprovalItem[] {
    return [...this.pending.values()].map(({ item }) => ({ ...item }))
  }

  approve(approvalId: string, operationHash: string): boolean {
    return this.finish(approvalId, operationHash, true, 'approved')
  }

  deny(approvalId: string, operationHash?: string): boolean {
    return this.finish(approvalId, operationHash, false, 'denied')
  }

  denyDevice(deviceId: string): number {
    return this.finishWhere((item) => item.deviceId === deviceId)
  }

  denyThread(threadId: string, epoch?: number): number {
    return this.finishWhere(
      (item) => item.threadId === threadId && (epoch === undefined || item.epoch === epoch)
    )
  }

  clear(): void {
    this.finishWhere(() => true)
  }

  private finish(
    approvalId: string,
    operationHash: string | undefined,
    approved: boolean,
    state: 'approved' | 'denied'
  ): boolean {
    const current = this.pending.get(approvalId)
    if (!current || (operationHash && current.item.operationHash !== operationHash)) return false
    clearTimeout(current.timer)
    current.item.state = state
    this.pending.delete(approvalId)
    current.resolve(approved)
    return true
  }

  private finishWhere(predicate: (item: MobileApprovalItem) => boolean): number {
    let count = 0
    for (const [approvalId, current] of this.pending) {
      if (!predicate(current.item)) continue
      clearTimeout(current.timer)
      current.item.state = 'denied'
      this.pending.delete(approvalId)
      current.resolve(false)
      count += 1
    }
    return count
  }
}

export const MOBILE_APPROVAL_TTL_MS = APPROVAL_TTL_MS

type ApprovalDecision = 'approve' | 'deny'

interface MobileApprovalChallenge {
  challengeId: string
  deviceId: string
  keyId: string
  approvalId: string
  operationHash: string
  decision: ApprovalDecision
  epoch: number
  expiresAt: string
  used: boolean
}

/** Desktop verifier for password-unlocked Android approval keys. */
export class MobileApprovalAuthority {
  private readonly challenges = new Map<string, MobileApprovalChallenge>()

  constructor(
    private readonly store: MobileStore,
    private readonly queue: MobileApprovalQueue,
    private readonly serverInstanceId: string
  ) {}

  registerKey(deviceId: string, keyId: string, publicKey: string) {
    const encoded = Buffer.from(publicKey, 'base64')
    if (encoded.length < 32 || encoded.length > 2048) throw new Error('invalid approval public key')
    try {
      createPublicKey({ key: encoded, format: 'der', type: 'spki' })
    } catch {
      throw new Error('invalid approval public key')
    }
    const expectedKeyId = createHash('sha256').update(encoded).digest('hex').slice(0, 24)
    if (expectedKeyId !== keyId) throw new Error('approval key id does not match public key')
    return this.store.registerApprovalKey(deviceId, keyId, publicKey)
  }

  challenge(
    deviceId: string,
    approvalId: string,
    operationHash: string,
    decision: ApprovalDecision,
    now = Date.now()
  ) {
    const item = this.queue.listPending().find((candidate) => candidate.approvalId === approvalId)
    if (!item || item.deviceId !== deviceId || item.operationHash !== operationHash)
      throw new Error('approval is not pending for this device and operation')
    const expiresAt = new Date(Math.min(new Date(item.expiresAt).getTime(), now + 60_000))
    if (expiresAt.getTime() <= now) throw new Error('approval has expired')
    const key = this.store.getApprovalKey(deviceId)
    if (!key) throw new Error('approval key is not registered')
    const challenge: MobileApprovalChallenge = {
      challengeId: randomUUID(),
      deviceId,
      keyId: key.keyId,
      approvalId,
      operationHash,
      decision,
      epoch: item.epoch,
      expiresAt: expiresAt.toISOString(),
      used: false,
    }
    this.purge(now)
    this.challenges.set(challenge.challengeId, challenge)
    return {
      challengeId: challenge.challengeId,
      serverInstanceId: this.serverInstanceId,
      deviceId,
      approvalId,
      operationHash,
      decision,
      epoch: challenge.epoch,
      expiresAt: challenge.expiresAt,
    }
  }

  challengeControlResume(deviceId: string, epoch: number, now = Date.now()) {
    const key = this.store.getApprovalKey(deviceId)
    if (!key) throw new Error('approval key is not registered')
    const operationHash = createHash('sha256')
      .update(`openpi-control-resume-v1|${this.serverInstanceId}|${deviceId}|${epoch}`)
      .digest('hex')
    const expiresAt = new Date(now + 60_000).toISOString()
    const challenge: MobileApprovalChallenge = {
      challengeId: randomUUID(),
      deviceId,
      keyId: key.keyId,
      approvalId: MOBILE_CONTROL_RESUME_APPROVAL_ID,
      operationHash,
      decision: 'approve',
      epoch,
      expiresAt,
      used: false,
    }
    this.purge(now)
    this.challenges.set(challenge.challengeId, challenge)
    return {
      challengeId: challenge.challengeId,
      serverInstanceId: this.serverInstanceId,
      deviceId,
      approvalId: challenge.approvalId,
      operationHash,
      decision: challenge.decision,
      epoch,
      expiresAt,
    }
  }

  resolveControlResume(
    deviceId: string,
    input: {
      challengeId: string
      approvalId: string
      operationHash: string
      keyId: string
      signature: string
    },
    expectedEpoch: number,
    now = Date.now()
  ): { accepted: true } {
    const challenge = this.challenges.get(input.challengeId)
    if (!challenge || challenge.used)
      throw new Error('approval challenge is invalid or already used')
    if (
      challenge.deviceId !== deviceId ||
      challenge.approvalId !== input.approvalId ||
      challenge.operationHash !== input.operationHash ||
      challenge.epoch !== expectedEpoch ||
      challenge.decision !== 'approve'
    )
      throw new Error('approval challenge binding is invalid')
    challenge.used = true
    if (new Date(challenge.expiresAt).getTime() <= now)
      throw new Error('approval challenge has expired')
    const key = this.store.getApprovalKey(deviceId)
    if (!key || key.keyId !== input.keyId) throw new Error('approval key is invalid')
    if (
      !verifySignature(
        key.publicKey,
        canonicalChallenge(this.serverInstanceId, challenge),
        input.signature
      )
    )
      throw new Error('approval signature is invalid')
    return { accepted: true }
  }

  resolve(
    deviceId: string,
    input: {
      challengeId?: string
      approvalId?: string
      operationHash: string
      decision: ApprovalDecision
      keyId?: string
      signature?: string
    },
    now = Date.now()
  ): { accepted: true; decision: ApprovalDecision } {
    if (input.decision === 'deny' && input.approvalId && !input.challengeId) {
      if (!this.queue.deny(input.approvalId, input.operationHash))
        throw new Error('approval is no longer pending')
      return { accepted: true, decision: 'deny' }
    }
    const challenge = input.challengeId ? this.challenges.get(input.challengeId) : undefined
    if (!challenge || challenge.used)
      throw new Error('approval challenge is invalid or already used')
    if (
      challenge.deviceId !== deviceId ||
      challenge.operationHash !== input.operationHash ||
      challenge.decision !== input.decision ||
      challenge.approvalId !== input.approvalId
    )
      throw new Error('approval challenge binding is invalid')
    challenge.used = true
    if (new Date(challenge.expiresAt).getTime() <= now)
      throw new Error('approval challenge has expired')
    if (input.decision === 'approve') {
      const key = this.store.getApprovalKey(deviceId)
      if (!key || key.keyId !== input.keyId || !input.signature)
        throw new Error('approval key is invalid')
      if (
        !verifySignature(
          key.publicKey,
          canonicalChallenge(this.serverInstanceId, challenge),
          input.signature
        )
      )
        throw new Error('approval signature is invalid')
      if (!this.queue.approve(challenge.approvalId, challenge.operationHash))
        throw new Error('approval is no longer pending')
    } else if (!this.queue.deny(challenge.approvalId, challenge.operationHash)) {
      throw new Error('approval is no longer pending')
    }
    return { accepted: true, decision: input.decision }
  }

  private purge(now: number): void {
    for (const [id, challenge] of this.challenges) {
      if (challenge.used || new Date(challenge.expiresAt).getTime() <= now)
        this.challenges.delete(id)
    }
    while (this.challenges.size > 256)
      this.challenges.delete(this.challenges.keys().next().value ?? '')
  }
}

function canonicalChallenge(serverInstanceId: string, challenge: MobileApprovalChallenge): Buffer {
  return Buffer.from(
    [
      'openpi-approval-v1',
      serverInstanceId,
      challenge.deviceId,
      challenge.challengeId,
      challenge.approvalId,
      challenge.operationHash,
      challenge.decision,
      String(challenge.epoch),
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
