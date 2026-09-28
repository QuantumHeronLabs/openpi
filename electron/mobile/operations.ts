import { createHash } from 'node:crypto'
import type { MobileOperationalOverview, MobileV2Thread } from '../../src/lib/mobile/v2'
import type {
  MobileAttentionItem,
  MobileOperationalReceipt,
  MobileProjectHealth,
  MobileThreadActionContext,
} from '../../src/lib/mobile/v2Types'
import type { MobileProjectRef, MobileStore } from './store'

type HandoffState = MobileOperationalOverview['handoff']['state']

interface OperationalThread {
  threadId: string
  projectId: string
  title: string
  updatedAt: string
  archived: boolean
  publicStatus: 'working' | 'needs_input' | 'ready_to_review' | 'could_not_finish'
  reviewSummary?: {
    files: number
    addedLines: number
    removedLines: number
  } | null
  actionContext?: MobileThreadActionContext
}

function toV2Thread(thread: OperationalThread): MobileV2Thread {
  return {
    threadId: thread.threadId,
    projectId: thread.projectId,
    title: thread.title,
    mode: 'ask',
    createdAt: thread.updatedAt,
    updatedAt: thread.updatedAt,
    pinned: false,
    archived: thread.archived,
    publicStatus: thread.publicStatus,
    capabilities: [],
    reviewSummary: thread.reviewSummary ?? null,
    ...(thread.actionContext ? { actionContext: thread.actionContext } : {}),
  }
}

function receiptId(seed: string): string {
  return createHash('sha256').update(seed, 'utf8').digest('hex').slice(0, 32)
}

function health(
  project: MobileProjectRef,
  threads: OperationalThread[],
  attention: MobileAttentionItem[],
  now: string
): MobileProjectHealth {
  const projectAttention = attention.filter((item) => item.projectId === project.projectId)
  const projectThreads = threads.filter((thread) => thread.projectId === project.projectId)
  const hasEvidence =
    projectThreads.length > 0 ||
    project.activeSessionCount !== undefined ||
    project.dirtyState !== undefined
  const reviewFileCount = projectThreads.reduce(
    (sum, thread) => sum + (thread.reviewSummary?.files ?? 0),
    0
  )
  const state: MobileProjectHealth['state'] = projectAttention.some((item) =>
    ['approval', 'input', 'blocked', 'failure'].includes(item.kind)
  )
    ? 'needs_attention'
    : projectAttention.some((item) => item.kind === 'review') || reviewFileCount > 0
      ? 'needs_review'
      : project.available === false || !hasEvidence
        ? 'unknown'
        : 'safe_to_continue'
  const reason =
    state === 'needs_attention'
      ? `${projectAttention.length} item${projectAttention.length === 1 ? '' : 's'} need attention.`
      : state === 'needs_review'
        ? `${reviewFileCount} file${reviewFileCount === 1 ? '' : 's'} ready for review.`
        : state === 'unknown'
          ? 'Project availability is unknown.'
          : 'No blocking work is reported.'
  return {
    projectId: project.projectId,
    state,
    reason,
    updatedAt: now,
    activeCount: projectThreads.filter((thread) => thread.publicStatus === 'working').length,
    attentionCount: projectAttention.length,
    reviewFileCount,
  }
}

function threadReceipt(
  thread: OperationalThread,
  origin: MobileOperationalReceipt['origin'] = 'desktop'
): MobileOperationalReceipt {
  const reviewFileCount = thread.reviewSummary?.files ?? 0
  const outcome: MobileOperationalReceipt['outcome'] =
    thread.publicStatus === 'ready_to_review' && reviewFileCount > 0
      ? 'needs_review'
      : thread.publicStatus === 'could_not_finish'
        ? 'failed'
        : thread.publicStatus === 'working'
          ? 'accepted'
          : 'completed'
  return {
    receiptId: receiptId(`${thread.threadId}:${thread.publicStatus}:${thread.updatedAt}`),
    projectId: thread.projectId,
    threadId: thread.threadId,
    origin,
    kind: 'agent_turn',
    outcome,
    summary:
      outcome === 'needs_review'
        ? 'A bounded change set is ready for review.'
        : outcome === 'failed'
          ? 'The chat could not finish.'
          : outcome === 'accepted'
            ? 'The chat is working.'
            : reviewFileCount > 0
              ? 'The latest chat state is complete and has review evidence.'
              : 'The latest chat state is complete; file and test evidence is unknown.',
    changedFileCount: reviewFileCount,
    reviewFileCount,
    testStatus: 'unknown',
    elapsedMs: null,
    cost: null,
    requiresReview: outcome === 'needs_review',
    recoverySummary:
      outcome === 'failed' ? 'Open the thread to inspect the failure and retry safely.' : null,
    at: thread.updatedAt,
  }
}

export function projectOperationalOverview(
  projects: MobileProjectRef[],
  threads: OperationalThread[],
  attention: MobileAttentionItem[],
  store: MobileStore,
  handoff: { state: HandoffState; reason: string } = {
    state: 'live',
    reason: 'Desktop is connected.',
  }
): MobileOperationalOverview {
  const generatedAt = new Date().toISOString()
  const active = threads.filter((thread) => !thread.archived && thread.publicStatus === 'working')
  const readyForReview = threads.filter(
    (thread) =>
      !thread.archived &&
      thread.publicStatus === 'ready_to_review' &&
      (thread.reviewSummary?.files ?? 0) > 0
  )
  const recent = [...threads]
    .filter((thread) => !thread.archived)
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    .slice(0, 50)
  const healthRows = projects.map((project) => health(project, threads, attention, generatedAt))
  const receipts = store.listOperationalReceipts(undefined, undefined, 0, 20)
  return {
    generatedAt,
    revision: 0,
    needsAttention: attention.slice(0, 50),
    working: active.slice(0, 50).map(toV2Thread),
    readyForReview: readyForReview.slice(0, 50).map(toV2Thread),
    recent: recent.map(toV2Thread),
    projects: healthRows,
    handoff: { ...handoff, updatedAt: generatedAt },
    receipts,
  }
}

export class OperationalReadModel {
  private snapshot: MobileOperationalOverview | null = null
  private revision = 0
  private signature = ''

  refresh(
    projects: MobileProjectRef[],
    threads: OperationalThread[],
    attention: MobileAttentionItem[],
    store: MobileStore,
    handoff?: { state: HandoffState; reason: string }
  ): boolean {
    const candidate = projectOperationalOverview(projects, threads, attention, store, handoff)
    const { receipts: _receipts, ...withoutReceipts } = candidate
    const signature = JSON.stringify({
      ...withoutReceipts,
      generatedAt: '',
      revision: 0,
      projects: candidate.projects.map((project) => ({ ...project, updatedAt: '' })),
      handoff: { ...candidate.handoff, updatedAt: '' },
    })
    if (signature === this.signature) return false
    for (const thread of threads.filter((item) => !item.archived).slice(0, 50)) {
      store.saveOperationalReceipt(threadReceipt(thread))
    }
    const refreshed = projectOperationalOverview(projects, threads, attention, store, handoff)
    this.revision += 1
    this.signature = signature
    this.snapshot = { ...refreshed, revision: this.revision }
    return true
  }

  read(
    projects: MobileProjectRef[],
    threads: OperationalThread[],
    attention: MobileAttentionItem[],
    store: MobileStore,
    handoff?: { state: HandoffState; reason: string }
  ): MobileOperationalOverview {
    return this.snapshot ?? projectOperationalOverview(projects, threads, attention, store, handoff)
  }
}

export function listOperationalReceipts(
  store: MobileStore,
  projectId: string | undefined,
  threadId: string | undefined,
  cursor: number
) {
  const items = store.listOperationalReceipts(projectId, threadId, cursor, 50)
  return { items, nextCursor: items.length === 50 ? cursor + items.length : null }
}
