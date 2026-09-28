import { randomUUID } from 'node:crypto'
import type {
  MobileApprovalV2OperationKind,
  MobileVisibleSurface,
} from '../../src/lib/mobile/v2Scopes'
import { approvalV2Policy } from './approvalPolicy'

export const MOBILE_APPROVAL_V2_TTL_MS = 60_000

export type MobileApprovalV2Decision = 'approve' | 'deny'
export type MobileApprovalV2Origin = 'desktop' | 'mobile' | 'agent'

export interface MobileApprovalV2Request {
  projectId: string
  threadId: string | null
  origin: MobileApprovalV2Origin
  epoch: number
  revision: number
  operationKind: MobileApprovalV2OperationKind
  operationHash: string
  /** Rechecks the source operation immediately before an approval takes effect. */
  isCurrent: () => boolean
}

export interface MobileApprovalV2Pending {
  approvalId: string
  projectId: string
  threadId: string | null
  origin: MobileApprovalV2Origin
  epoch: number
  revision: number
  operationKind: MobileApprovalV2OperationKind
  operationHash: string
  allowedSurfaces: readonly MobileVisibleSurface[]
  expiresAt: string
}

interface PendingApproval {
  item: MobileApprovalV2Pending
  isCurrent: () => boolean
  resolve: (decision: MobileApprovalV2Decision) => void
  timer: ReturnType<typeof setTimeout>
}

export interface MobileApprovalV2Handle {
  approvalId: string
  decision: Promise<MobileApprovalV2Decision>
}

/**
 * Main-owned pending-operation registry. It deliberately stores no filesystem
 * content or command data; future save/Git services bind their digest and a
 * live validation callback here before asking mobile for approval.
 */
export class MobileApprovalV2Broker {
  private readonly pending = new Map<string, PendingApproval>()

  request(input: MobileApprovalV2Request, now = Date.now()): Promise<MobileApprovalV2Decision> {
    return this.start(input, now).decision
  }

  start(
    input: MobileApprovalV2Request,
    now = Date.now(),
    approvalId = randomUUID()
  ): MobileApprovalV2Handle {
    const policy = approvalV2Policy(input.operationKind)
    if (!policy || !input.isCurrent()) return { approvalId: '', decision: Promise.resolve('deny') }
    if (this.pending.has(approvalId)) return { approvalId: '', decision: Promise.resolve('deny') }
    const expiresAt = new Date(now + MOBILE_APPROVAL_V2_TTL_MS).toISOString()
    const item: MobileApprovalV2Pending = {
      approvalId,
      projectId: input.projectId,
      threadId: input.threadId,
      origin: input.origin,
      epoch: input.epoch,
      revision: input.revision,
      operationKind: input.operationKind,
      operationHash: input.operationHash,
      allowedSurfaces: policy.allowedSurfaces,
      expiresAt,
    }
    const decision = new Promise<MobileApprovalV2Decision>((resolve) => {
      const timer = setTimeout(() => this.finish(approvalId, 'deny'), MOBILE_APPROVAL_V2_TTL_MS)
      timer.unref?.()
      this.pending.set(approvalId, { item, isCurrent: input.isCurrent, resolve, timer })
    })
    return { approvalId, decision }
  }

  get(approvalId: string, now = Date.now()): MobileApprovalV2Pending | null {
    const current = this.pending.get(approvalId)
    if (!current) return null
    if (new Date(current.item.expiresAt).getTime() <= now || !current.isCurrent()) {
      this.finish(approvalId, 'deny')
      return null
    }
    return cloneItem(current.item)
  }

  list(now = Date.now()): MobileApprovalV2Pending[] {
    return [...this.pending.keys()]
      .map((approvalId) => this.get(approvalId, now))
      .filter((item): item is MobileApprovalV2Pending => item !== null)
  }

  resolve(
    approvalId: string,
    expected: Pick<
      MobileApprovalV2Pending,
      'projectId' | 'threadId' | 'origin' | 'epoch' | 'revision' | 'operationKind' | 'operationHash'
    >,
    decision: MobileApprovalV2Decision,
    now = Date.now()
  ): boolean {
    const current = this.get(approvalId, now)
    if (!current || !sameOperation(current, expected)) return false
    this.finish(approvalId, decision)
    return true
  }

  cancel(approvalId: string): boolean {
    if (!this.pending.has(approvalId)) return false
    this.finish(approvalId, 'deny')
    return true
  }

  clear(): void {
    for (const approvalId of [...this.pending.keys()]) this.finish(approvalId, 'deny')
  }

  private finish(approvalId: string, decision: MobileApprovalV2Decision): void {
    const current = this.pending.get(approvalId)
    if (!current) return
    clearTimeout(current.timer)
    this.pending.delete(approvalId)
    current.resolve(decision)
  }
}

function sameOperation(
  left: MobileApprovalV2Pending,
  right: Pick<
    MobileApprovalV2Pending,
    'projectId' | 'threadId' | 'origin' | 'epoch' | 'revision' | 'operationKind' | 'operationHash'
  >
): boolean {
  return (
    left.projectId === right.projectId &&
    left.threadId === right.threadId &&
    left.origin === right.origin &&
    left.epoch === right.epoch &&
    left.revision === right.revision &&
    left.operationKind === right.operationKind &&
    left.operationHash === right.operationHash
  )
}

function cloneItem(item: MobileApprovalV2Pending): MobileApprovalV2Pending {
  return { ...item, allowedSurfaces: [...item.allowedSurfaces] }
}
