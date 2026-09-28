import type { SessionHistoryPage } from '../../src/lib/ipc'
import {
  type MobileActivity,
  type MobileAuthority,
  type MobileCapabilities,
  type MobileLifecycle,
  type MobileMessage,
  type MobileSnapshot,
  type MobileStatus,
  type MobileThreadMode,
  truncateMobileText,
} from '../../src/lib/mobile'

const DEFAULT_CAPABILITIES: MobileCapabilities = {
  canPrompt: false,
  canSteer: false,
  canFollowUp: false,
  canAbort: false,
  canAnswerInput: false,
  canReview: false,
  canSetMode: false,
  canUploadAttachments: false,
}

interface ThreadProjection {
  epoch: number
  revision: number
  cursor: number
  status: MobileStatus
  messages: MobileMessage[]
  steering: number
  followUp: number
  pendingInput?: { kind: string; prompt: string; expectedRunStateVersion?: number }
  active: boolean
  mode: MobileThreadMode
  lifecycle: MobileLifecycle
  activity: MobileActivity[]
}

export class MobileProjection {
  private readonly threads = new Map<string, ThreadProjection>()

  ensure(threadId: string): ThreadProjection {
    const existing = this.threads.get(threadId)
    if (existing) return existing
    const created: ThreadProjection = {
      epoch: 0,
      revision: 0,
      cursor: 0,
      status: 'ready_to_review',
      messages: [],
      steering: 0,
      followUp: 0,
      active: false,
      mode: 'ask',
      lifecycle: 'idle',
      activity: [],
    }
    this.threads.set(threadId, created)
    return created
  }

  observeEpoch(threadId: string, epoch: number): boolean {
    const state = this.ensure(threadId)
    if (epoch < state.epoch) return false
    if (epoch > state.epoch) {
      state.epoch = epoch
      state.revision += 1
      state.active = false
    }
    return true
  }

  applyEvent(threadId: string, epoch: number, event: Record<string, unknown>): boolean {
    if (!this.observeEpoch(threadId, epoch)) return false
    const state = this.ensure(threadId)
    const kind = typeof event.type === 'string' ? event.type : ''
    if (kind === 'agent_start' || kind === 'turn_start' || kind === 'tool_execution_start') {
      state.status = 'working'
      state.active = true
      state.lifecycle = kind === 'turn_start' ? 'running' : 'planning'
    } else if (kind === 'agent_settled') {
      state.status = 'ready_to_review'
      state.active = false
      state.lifecycle = 'ready_for_review'
    } else if (
      kind === 'session_error' ||
      kind === 'extension_error' ||
      (kind === 'auto_retry_end' && event.success === false)
    ) {
      state.status = 'could_not_finish'
      state.active = false
      state.lifecycle = 'failed'
    } else if (kind === 'queue_update') {
      const queue = isRecord(event.queue) ? event.queue : event
      state.steering = arrayLength(queue.steering)
      state.followUp = arrayLength(queue.followUp)
      state.lifecycle = state.steering + state.followUp > 0 ? 'queued' : state.lifecycle
    } else if (kind === 'run_control') {
      state.status = 'needs_input'
      state.active = false
      state.lifecycle = 'waiting_input'
    }
    const message = eventMessage(event)
    if (message) this.append(state, message)
    if (kind === 'tool_execution_start')
      this.recordActivity(state, toolCategory(event.toolName), 'running')
    if (kind === 'tool_execution_start')
      this.append(state, {
        role: 'system',
        text: `Tool activity: ${toolCategory(event.toolName)}`,
        truncated: false,
        at: new Date().toISOString(),
      })
    state.revision += 1
    state.cursor += 1
    return true
  }

  loadHistory(threadId: string, epoch: number, page: SessionHistoryPage): void {
    const state = this.ensure(threadId)
    state.epoch = Math.max(state.epoch, epoch)
    state.messages = page.messages.flatMap((entry) => projectHistoryEntry(entry)).slice(-30)
    state.revision += 1
  }

  snapshot(threadId: string, capabilities = DEFAULT_CAPABILITIES): MobileSnapshot {
    const state = this.ensure(threadId)
    return {
      threadId,
      epoch: state.epoch,
      revision: state.revision,
      messages: state.messages.slice(-30),
      queues: { steering: state.steering, followUp: state.followUp },
      publicStatus: state.status,
      mode: state.mode,
      capabilities: state.active
        ? capabilities
        : { ...capabilities, canSteer: false, canAbort: false },
      ...(state.pendingInput ? { pendingInput: state.pendingInput } : {}),
      lifecycle: state.lifecycle,
      activity: state.activity,
      authority: authorityFor(state.mode),
      cursor: state.cursor,
    }
  }

  setMode(threadId: string, mode: MobileThreadMode): void {
    const state = this.ensure(threadId)
    if (state.mode === mode) return
    state.mode = mode
    state.revision += 1
  }

  status(threadId: string): MobileStatus {
    return this.ensure(threadId).status
  }

  setPendingInput(
    threadId: string,
    prompt: string,
    kind = 'input',
    expectedRunStateVersion?: number
  ): void {
    const state = this.ensure(threadId)
    state.pendingInput = {
      kind,
      prompt: truncateMobileText(prompt, 1024).text,
      ...(expectedRunStateVersion === undefined ? {} : { expectedRunStateVersion }),
    }
    state.status = 'needs_input'
    state.revision += 1
  }

  clearPendingInput(threadId: string): void {
    const state = this.ensure(threadId)
    if (!state.pendingInput) return
    state.pendingInput = undefined
    if (!state.active && state.status === 'needs_input') {
      state.status = 'ready_to_review'
      state.lifecycle = 'ready_for_review'
    }
    state.revision += 1
  }

  activity(threadId: string): MobileActivity | undefined {
    return this.ensure(threadId).activity.at(-1)
  }

  touch(threadId: string): void {
    this.ensure(threadId).revision += 1
  }

  lifecycle(threadId: string): MobileLifecycle {
    return this.ensure(threadId).lifecycle
  }

  private recordActivity(
    state: ThreadProjection,
    category: string,
    activityState: MobileActivity['state']
  ): void {
    const kind =
      category === 'workspace read'
        ? 'workspace_read'
        : category === 'workspace edit'
          ? 'workspace_edit'
          : category === 'verification'
            ? 'verification'
            : 'delegation'
    const existing = state.activity.find(
      (item) => item.kind === kind && item.state === activityState
    )
    const next = {
      kind,
      state: activityState,
      count: Math.min(999, (existing?.count ?? 0) + 1),
      at: new Date().toISOString(),
    } satisfies MobileActivity
    state.activity = [...state.activity.filter((item) => item.kind !== kind), next].slice(-20)
  }

  private append(state: ThreadProjection, message: MobileMessage): void {
    state.messages.push({ ...message, text: redact(message.text) })
    if (state.messages.length > 30) state.messages.splice(0, state.messages.length - 30)
  }
}

function authorityFor(mode: MobileThreadMode): MobileAuthority {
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

function projectHistoryEntry(value: unknown): MobileMessage[] {
  if (!isRecord(value)) return []
  const message = isRecord(value.message) ? value.message : value
  const role =
    message.role === 'user' || message.role === 'assistant' || message.role === 'system'
      ? message.role
      : null
  if (!role) return []
  const text = contentText(message.content ?? message.text)
  if (!text) return []
  const bounded = truncateMobileText(redact(text))
  return [{ role, text: bounded.text, truncated: bounded.truncated, at: iso(message.timestamp) }]
}

function eventMessage(event: Record<string, unknown>): MobileMessage | null {
  const candidate = isRecord(event.message) ? event.message : event
  const role =
    candidate.role === 'user' || candidate.role === 'assistant' || candidate.role === 'system'
      ? candidate.role
      : null
  if (!role) return null
  const text = contentText(candidate.content ?? candidate.text)
  if (!text) return null
  const bounded = truncateMobileText(redact(text))
  return { role, text: bounded.text, truncated: bounded.truncated, at: iso(candidate.timestamp) }
}

function contentText(value: unknown): string {
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) return ''
  return value
    .flatMap((part) => (isRecord(part) && typeof part.text === 'string' ? [part.text] : []))
    .join('')
}

function redact(value: string): string {
  return value
    .replace(/[A-Za-z]:\\[^\s"'`]+/g, '[path]')
    .replace(/(?:^|\s)(?:\\\\|\/)(?:[^\s"'`]+\/){1,}[^\s"'`]+/g, ' [path]')
}

function toolCategory(value: unknown): string {
  if (typeof value !== 'string') return 'operation'
  const name = value.toLowerCase()
  if (name.includes('bash') || name.includes('shell')) return 'verification'
  if (name.includes('write') || name.includes('edit')) return 'workspace edit'
  if (
    name.includes('read') ||
    name.includes('find') ||
    name.includes('grep') ||
    name.includes('ls')
  )
    return 'workspace read'
  return 'operation'
}

function arrayLength(value: unknown): number {
  return Array.isArray(value) ? value.length : 0
}
function iso(value: unknown): string | null {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value))
    ? new Date(value).toISOString()
    : null
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
