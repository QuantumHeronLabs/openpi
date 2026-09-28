import { createHash } from 'node:crypto'
import type { MobileThread } from '../../src/lib/mobile'
import type { MobileAttentionItem } from '../../src/lib/mobile/v2Types'
import type { MobileApprovalItem } from './approval'
import type { MobileProjectRef } from './store'

type AttentionThread = MobileThread & { projectName: string }

function attentionId(seed: string): string {
  return createHash('sha256').update(seed, 'utf8').digest('hex').slice(0, 32)
}

function threadAttention(thread: AttentionThread): MobileAttentionItem | null {
  const lifecycle = thread.lifecycle ?? 'completed'
  const shared = {
    attentionId: attentionId(`${thread.threadId}:${lifecycle}`),
    projectId: thread.projectId,
    projectName: thread.projectName,
    threadId: thread.threadId,
    threadTitle: thread.title,
    lifecycle,
    createdAt: thread.updatedAt,
  }
  if (lifecycle === 'waiting_input' || thread.publicStatus === 'needs_input') {
    return {
      ...shared,
      kind: 'input',
      priority: 90,
      publicSummary: 'This chat is waiting for your input.',
    }
  }
  if (lifecycle === 'waiting_approval') return null
  if (lifecycle === 'blocked') {
    return {
      ...shared,
      kind: 'blocked',
      priority: 80,
      publicSummary: 'This chat is blocked and needs review.',
    }
  }
  if (lifecycle === 'failed' || thread.publicStatus === 'could_not_finish') {
    return {
      ...shared,
      kind: 'failure',
      priority: 79,
      publicSummary: 'This chat could not finish.',
    }
  }
  if (
    (lifecycle === 'ready_for_review' || thread.publicStatus === 'ready_to_review') &&
    (thread.reviewSummary?.files ?? 0) > 0
  ) {
    return {
      ...shared,
      kind: 'review',
      priority: 70,
      publicSummary: 'A review is ready.',
    }
  }
  return null
}

export function projectMobileAttention(
  projects: MobileProjectRef[],
  threads: MobileThread[],
  approvals: MobileApprovalItem[] = []
): MobileAttentionItem[] {
  const projectNames = new Map(projects.map((project) => [project.projectId, project.displayName]))
  const items = threads.flatMap((thread) => {
    const projectName = projectNames.get(thread.projectId)
    if (!projectName || thread.archived) return []
    const item = threadAttention({ ...thread, projectName })
    return item ? [item] : []
  })
  const byThread = new Map(threads.map((thread) => [thread.threadId, thread]))
  for (const approval of approvals) {
    const thread = byThread.get(approval.threadId)
    const projectName = thread ? projectNames.get(thread.projectId) : undefined
    if (!thread || !projectName || thread.archived) continue
    items.push({
      attentionId: attentionId(`approval:${approval.approvalId}`),
      kind: 'approval',
      priority: 100,
      projectId: thread.projectId,
      projectName,
      threadId: thread.threadId,
      threadTitle: thread.title,
      publicSummary: 'Desktop approval is required before this chat can continue.',
      lifecycle: 'waiting_approval',
      createdAt: approval.createdAt,
      approvalId: approval.approvalId,
      operationHash: approval.operationHash,
      riskLevel: 'high',
      expectedEffect: 'Allow the pending Desktop policy action to continue.',
      recoverySummary: 'Denying leaves the chat paused for later review.',
      expiresAt: approval.expiresAt,
    })
  }
  return items.sort(
    (left, right) => right.priority - left.priority || right.createdAt.localeCompare(left.createdAt)
  )
}
