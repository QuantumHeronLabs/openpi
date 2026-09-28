import type { WebSocket } from 'ws'
import { z } from 'zod'
import type {
  MobileEnvelope,
  MobileErrorCode,
  MobileProject,
  MobileRequest,
  MobileSnapshot,
  MobileThread,
} from '../../src/lib/mobile'
import { mobileSnapshotSchema, mobileThreadSchema } from '../../src/lib/mobile'
import type { MobileV2Request } from '../../src/lib/mobile/v2'
import {
  mobileAttentionPageSchema,
  mobileFactoryPageSchema,
  mobileOperationalOverviewSchema,
  mobileOperationalReceiptSchema,
  mobileServicePageSchema,
  mobileUsageSummarySchema,
  mobileV2HostOverviewSchema,
  mobileV2ModelPageSchema,
  mobileV2OperationSchema,
  mobileV2ProjectSchema,
  mobileV2ReviewDiffSchema,
  mobileV2SearchPageSchema,
  mobileV2SnapshotSchema,
  mobileV2ThreadSchema,
} from '../../src/lib/mobile/v2'
import type { MobileClientFeature } from './clientFeatures'
import type { MobilePresence } from './presence'
import { baselineMobileScopes } from './scopePolicy'
import type { MobileDevice, MobileProjectRef, MobileStore, MobileThreadRef } from './store'
import { projectGitV2Response } from './v2GitResponse'
import { projectWorkspaceV2Response } from './v2WorkspaceResponse'

export { requiredScope } from './scopeCatalog'

/** Compatibility export for v1 pairing and existing gateway consumers. */
export const SCOPES = [...baselineMobileScopes]
export const MAX_CLIENTS = 5
export const MAX_RING = 1_000
export const RING_TTL_MS = 5 * 60_000
export const V2_CATALOG_PAGE_SIZE = 25

export interface MobileGatewayDeps {
  store: MobileStore
  listProjects: () => MobileProjectRef[]
  listThreads: (projectId: string) => MobileThreadRef[]
  snapshot: (device: MobileDevice, threadId: string) => Promise<MobileSnapshot>
  dispatch: (device: MobileDevice, request: MobileRequest) => Promise<unknown>
  /** Native v2 boundary. Omit only while the explicit legacy adapter is used. */
  dispatchV2?: (
    device: MobileDevice,
    request: MobileV2Request,
    session: MobileGatewaySession
  ) => Promise<unknown>
  /** Narrow recovery hook for durable operations whose generic request ledger is pending. */
  recoverV2Request?: (
    device: MobileDevice,
    request: MobileV2Request,
    session: MobileGatewaySession
  ) => Promise<MobileGatewayRecovery>
  /** Presence is process-local and clears as soon as its socket disconnects. */
  onPresenceChanged?: (
    deviceId: string,
    connectionId: string,
    presence: MobilePresence | null
  ) => void
}

/** Server-owned authenticated-connection identity; never supplied by Android. */
export interface MobileGatewaySession {
  connectionId: string
  clientFeatures: readonly MobileClientFeature[]
}

export type MobileGatewayRecovery =
  | { kind: 'none' }
  | { kind: 'response'; payload: unknown }
  | { kind: 'unknown' }
  | { kind: 'error'; code: MobileErrorCode; message: string }

export interface MobileGatewayOptions {
  verifyAddress?: (address: string) => boolean
}

export interface Client {
  socket: WebSocket
  device: MobileDevice
  protocolVersion: 1 | 2
  connectionId: string
  presence?: MobilePresence | null
  /** Threads this authenticated connection has explicitly opened. */
  subscriptions: Set<string>
  seen: Map<string, { at: number; response: MobileEnvelope }>
  windowStarted: number
  requestCount: number
  mutationCount: number
  clientFeatures?: readonly MobileClientFeature[]
  uploadWindowStarted?: number
  uploadChunkCount?: number
  uploadBytes?: number
}

export function canReceiveThreadEvent(client: Client, threadId: string | undefined): boolean {
  if (!threadId) return true
  return client.subscriptions.has(threadId)
}

export function canReceiveScopedEvent(client: Client, event: MobileEnvelope): boolean {
  return !event.requiredScope || client.device.scopes.includes(event.requiredScope)
}

export function filterThreadEvents(client: Client, events: MobileEnvelope[]): MobileEnvelope[] {
  return events.filter(
    (event) => canReceiveThreadEvent(client, event.threadId) && canReceiveScopedEvent(client, event)
  )
}

export interface RingItem {
  sequence: number
  at: number
  envelope: MobileEnvelope
}

export type ReplayResult =
  | { mode: 'replay'; events: MobileEnvelope[]; cursor: number }
  | { mode: 'snapshot'; cursor: number }

/**
 * Selects a contiguous, still-retained event suffix. A cursor that predates
 * the ring (or is ahead of the current sequence) must fall back to a snapshot.
 */
export function replayFrom(
  ring: RingItem[],
  cursor: number | undefined,
  currentSequence: number
): ReplayResult {
  const requested = cursor ?? 0
  if (requested < 0 || requested > currentSequence)
    return { mode: 'snapshot', cursor: currentSequence }
  const events = ring.filter((item) => item.sequence > requested).map((item) => item.envelope)
  const first = ring[0]?.sequence
  if (events.length > 0 && first !== undefined && requested + 1 < first)
    return { mode: 'snapshot', cursor: currentSequence }
  return { mode: 'replay', events, cursor: currentSequence }
}

export function ringBytes(ring: RingItem[]): number {
  return ring.reduce((sum, item) => sum + Buffer.byteLength(JSON.stringify(item.envelope)), 0)
}

export function withinRate(client: Client, op: string, uploadBytes = 0): boolean {
  const now = Date.now()
  if (op === 'workspace.file.save.chunk') {
    if ((client.uploadWindowStarted ?? 0) + 60_000 <= now) {
      client.uploadWindowStarted = now
      client.uploadChunkCount = 0
      client.uploadBytes = 0
    }
    client.uploadWindowStarted ??= now
    client.uploadChunkCount = (client.uploadChunkCount ?? 0) + 1
    client.uploadBytes = (client.uploadBytes ?? 0) + uploadBytes
    return client.uploadChunkCount <= 256 && client.uploadBytes <= 2 * 1024 * 1024
  }
  if (now - client.windowStarted >= 60_000) {
    client.windowStarted = now
    client.requestCount = 0
    client.mutationCount = 0
  }
  client.requestCount += 1
  const mutation =
    op === 'thread.prompt' ||
    op === 'thread.follow_up' ||
    op === 'thread.steer' ||
    op === 'thread.abort' ||
    op === 'thread.rename' ||
    op === 'thread.pin' ||
    op === 'thread.archive' ||
    op === 'thread.compact' ||
    op === 'thread.create' ||
    op === 'thread.fork' ||
    op === 'side.create' ||
    op === 'side.send_to_parent' ||
    op === 'run.answer_input' ||
    op.startsWith('goal.') ||
    op === 'model.select' ||
    op === 'thinking.select' ||
    op === 'scope.upgrade.key.register' ||
    op === 'scope.upgrade.confirm' ||
    op === 'approval.v2.challenge' ||
    op === 'approval.v2.resolve' ||
    op.startsWith('attachment.') ||
    op === 'workspace.file.save.begin' ||
    op === 'workspace.file.save.commit' ||
    op === 'workspace.file.save.cancel' ||
    op === 'git.stage' ||
    op === 'git.unstage' ||
    op === 'git.commit'
  if (mutation) client.mutationCount += 1
  return client.requestCount <= 60 && (!mutation || client.mutationCount <= 10)
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

export function projectProjects(projects: MobileProjectRef[]): MobileProject[] {
  return projects.map(
    ({
      projectId,
      displayName,
      executionKind,
      available,
      canCreate,
      canCreateWorktree,
      lastActivityAt,
      branch,
      dirtyState,
      activeSessionCount,
      attentionCount,
      createIntents,
    }) => ({
      projectId,
      displayName,
      ...(executionKind ? { executionKind } : {}),
      ...(available === undefined ? {} : { available }),
      canCreate: canCreate ?? (executionKind === 'local' && available !== false),
      canCreateWorktree: canCreateWorktree ?? (executionKind === 'local' && available !== false),
      ...(lastActivityAt ? { lastActivityAt } : {}),
      ...(branch ? { branch } : {}),
      ...(dirtyState ? { dirtyState } : {}),
      ...(activeSessionCount === undefined ? {} : { activeSessionCount }),
      ...(attentionCount === undefined ? {} : { attentionCount }),
      ...(createIntents ? { createIntents } : {}),
    })
  )
}

export function projectThreads(
  threads: MobileThreadRef[],
  status: (id: string) => MobileThread['publicStatus'],
  capabilities: (id: string) => MobileThread['capabilities'],
  pinned: (id: string) => boolean = () => false,
  lifecycle: (id: string) => MobileThread['lifecycle'] = (id) => lifecycleFor(status(id)),
  activity: (id: string) => MobileThread['activity'] = () => null
): MobileThread[] {
  return threads.map((thread) => ({
    threadId: thread.threadId,
    projectId: thread.projectId,
    title: thread.title,
    createdAt: thread.updatedAt,
    updatedAt: thread.updatedAt,
    publicStatus: status(thread.threadId),
    capabilities: capabilities(thread.threadId),
    mode: thread.mode ?? 'ask',
    pinned: pinned(thread.threadId),
    archived: thread.sessionPath.endsWith('.jsonl.archived'),
    lifecycle: thread.lifecycle ?? lifecycle(thread.threadId),
    activity: thread.activity ?? activity(thread.threadId),
    ...(thread.reviewSummary === undefined ? {} : { reviewSummary: thread.reviewSummary }),
  }))
}

export function projectV2Response(op: string, payload: unknown, cursor = 0): unknown {
  const workspace = projectWorkspaceV2Response(op, payload)
  if (workspace !== undefined) return workspace
  const git = projectGitV2Response(op, payload)
  if (git !== undefined) return git
  if (op === 'attention.list') {
    const parsed = mobileAttentionPageSchema.safeParse(payload)
    return parsed.success ? parsed.data : payload
  }
  if (op === 'usage.summary') {
    const parsed = mobileUsageSummarySchema.safeParse(payload)
    return parsed.success ? parsed.data : payload
  }
  if (op === 'operations.overview') {
    const parsed = mobileOperationalOverviewSchema.safeParse(payload)
    if (parsed.success) return parsed.data
    const now = new Date().toISOString()
    return {
      generatedAt: now,
      revision: 0,
      needsAttention: [],
      working: [],
      readyForReview: [],
      recent: [],
      projects: [],
      handoff: { state: 'stale', reason: 'Operational state is unavailable.', updatedAt: now },
      receipts: [],
    }
  }
  if (op === 'operations.receipts.list') {
    const parsed = z
      .object({
        items: z.array(mobileOperationalReceiptSchema).max(50),
        nextCursor: z.number().int().nonnegative().nullable(),
      })
      .safeParse(payload)
    return parsed.success ? parsed.data : { items: [], nextCursor: null }
  }
  if (op === 'factory.list') {
    const parsed = mobileFactoryPageSchema.safeParse(payload)
    return parsed.success ? parsed.data : { items: [] }
  }
  if (op === 'services.list') {
    const parsed = mobileServicePageSchema.safeParse(payload)
    return parsed.success
      ? parsed.data
      : {
          projectId: '00000000-0000-4000-8000-000000000000',
          revision: '0'.repeat(64),
          items: [],
        }
  }
  if (op === 'models.list') {
    const parsed = mobileV2ModelPageSchema.safeParse(payload)
    return parsed.success ? parsed.data : payload
  }
  if (op === 'review.diff') {
    const parsed = mobileV2ReviewDiffSchema.safeParse(payload)
    return parsed.success ? parsed.data : payload
  }
  if (op === 'operation.get') {
    const parsed = mobileV2OperationSchema.safeParse(payload)
    return parsed.success ? parsed.data : payload
  }
  if (op === 'cockpit.overview') {
    const parsed = mobileV2HostOverviewSchema.safeParse(payload)
    if (parsed.success) return parsed.data
    if (!isRecord(payload)) return payload
    const active = mobileThreadSchema.array().safeParse(payload.active)
    const recent = mobileThreadSchema.array().safeParse(payload.recent)
    if (!active.success || !recent.success) return payload
    return {
      generatedAt:
        typeof payload.generatedAt === 'string' ? payload.generatedAt : new Date().toISOString(),
      active: active.data.map(projectV2Thread),
      recent: recent.data.map(projectV2Thread),
    }
  }
  if (op === 'catalog.search') {
    const parsed = mobileV2SearchPageSchema.safeParse(payload)
    if (parsed.success) return parsed.data
    if (!isRecord(payload) || !Array.isArray(payload.items)) return payload
    const items: unknown[] = []
    for (const item of payload.items) {
      if (!isRecord(item) || (item.kind !== 'project' && item.kind !== 'thread')) continue
      if (item.kind === 'project') {
        const project = mobileV2ProjectSchema.safeParse(item.project)
        if (project.success) items.push({ kind: 'project' as const, project: project.data })
        continue
      }
      const thread = mobileThreadSchema.safeParse(item.thread)
      const projectName = typeof item.projectName === 'string' ? item.projectName : ''
      if (thread.success && projectName) {
        items.push({ kind: 'thread' as const, projectName, thread: projectV2Thread(thread.data) })
      }
    }
    return mobileV2SearchPageSchema.parse({
      items,
      nextCursor:
        typeof payload.nextCursor === 'number' || payload.nextCursor === null
          ? payload.nextCursor
          : null,
    })
  }
  if (op === 'projects.list') {
    const parsed = mobileV2ProjectSchema.array().safeParse(payload)
    if (!parsed.success) return payload
    return pageV2Catalog(parsed.data, cursor)
  }
  if (op === 'threads.list') {
    const v2 = mobileV2ThreadSchema.array().safeParse(payload)
    if (v2.success) return pageV2Catalog(v2.data, cursor)
    const parsed = mobileThreadSchema.array().safeParse(payload)
    if (!parsed.success) return payload
    const projected = parsed.data.map(projectV2Thread)
    return pageV2Catalog(projected, cursor)
  }
  if (op === 'thread.open') {
    const parsed = mobileSnapshotSchema.safeParse(payload)
    if (!parsed.success) return payload
    return mobileV2SnapshotSchema.parse({
      threadId: parsed.data.threadId,
      epoch: parsed.data.epoch,
      revision: parsed.data.revision,
      mode: parsed.data.mode,
      messages: parsed.data.messages.map((message, index) => ({
        ...message,
        messageId: `${parsed.data.threadId}:${index}`,
      })),
      queueCounts: parsed.data.queues,
      publicStatus: parsed.data.publicStatus,
      lifecycle: parsed.data.lifecycle ?? lifecycleFor(parsed.data.publicStatus),
      goalSummary: parsed.data.goalSummary ?? null,
      attentionSummary: parsed.data.pendingInput ? 'Needs your input' : null,
      capabilities: v2Capabilities(parsed.data.capabilities),
      activity: parsed.data.activity ?? [],
      authority: parsed.data.authority ?? authorityFor(parsed.data.mode),
      ...(parsed.data.pendingInput ? { pendingInput: parsed.data.pendingInput } : {}),
      ...(parsed.data.reviewSummary ? { reviewSummary: parsed.data.reviewSummary } : {}),
      cursor: parsed.data.cursor,
    })
  }
  return payload
}

export function projectV2Thread(thread: MobileThread): Record<string, unknown> {
  return mobileV2ThreadSchema.parse({
    ...thread,
    mode: thread.mode ?? 'ask',
    createdAt: thread.updatedAt,
    pinned: thread.pinned,
    archived: thread.archived,
    capabilities: v2Capabilities(thread.capabilities),
    lifecycle: thread.lifecycle ?? lifecycleFor(thread.publicStatus),
    activity: thread.activity ?? null,
    reviewSummary: thread.reviewSummary ?? null,
  })
}

function lifecycleFor(status: MobileThread['publicStatus']): MobileThread['lifecycle'] {
  switch (status) {
    case 'working':
      return 'running'
    case 'needs_input':
      return 'waiting_input'
    case 'ready_to_review':
      return 'ready_for_review'
    case 'could_not_finish':
      return 'failed'
    default: {
      const _exhaustive: never = status
      return _exhaustive
    }
  }
}

function authorityFor(mode: MobileThread['mode']): string {
  switch (mode) {
    case 'plan':
      return 'read_only'
    case 'goal':
      return 'durable_run'
    case 'side':
      return 'side_read_only'
    case 'ask':
      return 'desktop_policy'
    default: {
      const _exhaustive: never = mode
      return _exhaustive
    }
  }
}

function pageV2Catalog<T>(
  items: T[],
  cursor: number
): {
  items: T[]
  nextCursor: number | null
} {
  const start = Math.min(cursor, items.length)
  const page = items.slice(start, start + V2_CATALOG_PAGE_SIZE)
  const nextCursor = start + page.length < items.length ? start + page.length : null
  return { items: page, nextCursor }
}

function v2Capabilities(capabilities: MobileThread['capabilities']): string[] {
  const result = ['threads:read']
  if (capabilities.canPrompt) result.push('threads:prompt')
  if (capabilities.canFollowUp) result.push('threads:queue')
  if (capabilities.canSteer) result.push('threads:steer')
  if (capabilities.canAbort) result.push('threads:abort')
  if (capabilities.canAnswerInput) result.push('runs:input')
  if (capabilities.canGoalStart) result.push('runs:read')
  if (capabilities.canGoalPause) result.push('runs:pause')
  if (capabilities.canGoalResume) result.push('runs:resume')
  if (capabilities.canPrompt) result.push('models:select')
  if (capabilities.canReview) result.push('review:read')
  if (capabilities.canReviewComment) result.push('review:comment')
  if (capabilities.canManage) result.push('threads:manage')
  if (capabilities.canCreate) result.push('threads:create')
  if (capabilities.canSideCreate || capabilities.canSideSendToParent) result.push('threads:side')
  if (capabilities.canUploadAttachments) result.push('attachments:upload')
  return result
}
