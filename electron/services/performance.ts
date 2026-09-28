export type PerformanceMetric =
  | 'send_to_accept'
  | 'time_to_first_token'
  | 'tool_execution'
  | 'agent_turn'
  | 'overview_refresh'
  | 'git_review'
  | 'mobile_round_trip'
  | 'renderer_update'

type MetricSample = {
  metric: PerformanceMetric
  durationMs: number
  at: number
}

type PendingTurn = {
  startedAt: number
  firstTokenRecorded: boolean
}

const MAX_SAMPLES = 500

function eventString(event: Record<string, unknown>, key: string): string | null {
  const value = event[key]
  return typeof value === 'string' && value.length > 0 ? value : null
}

function percentile(values: number[], fraction: number): number | null {
  if (values.length === 0) return null
  const sorted = [...values].sort((left, right) => left - right)
  const index = Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)
  return Math.round(sorted[index] ?? 0)
}

export class PerformanceTracker {
  private readonly samples: MetricSample[] = []
  private readonly pendingSends = new Map<string, number>()
  private readonly pendingTurns = new Map<string, PendingTurn>()
  private readonly pendingTools = new Map<string, number>()

  now(): number {
    return Date.now()
  }

  beginSend(threadId: string, at = this.now()): void {
    this.pendingSends.set(threadId, at)
  }

  observeSessionEvent(threadId: string, event: Record<string, unknown>, at = this.now()): void {
    const eventType = eventString(event, 'type')
    if (!eventType) return

    if (eventType === 'agent_start') {
      const sendStartedAt = this.pendingSends.get(threadId)
      if (sendStartedAt !== undefined) {
        this.record('send_to_accept', at - sendStartedAt, at)
        this.pendingSends.delete(threadId)
      }
      this.pendingTurns.set(threadId, { startedAt: at, firstTokenRecorded: false })
      return
    }

    if (eventType === 'message_update') {
      const turn = this.pendingTurns.get(threadId)
      const assistantEvent = event.assistantMessageEvent
      const eventName =
        assistantEvent && typeof assistantEvent === 'object'
          ? eventString(assistantEvent as Record<string, unknown>, 'type')
          : null
      if (turn && !turn.firstTokenRecorded && eventName === 'text_delta') {
        this.record('time_to_first_token', at - turn.startedAt, at)
        turn.firstTokenRecorded = true
      }
      return
    }

    if (eventType === 'tool_execution_start') {
      const callId =
        eventString(event, 'toolCallId') ??
        eventString(event, 'tool_call_id') ??
        eventString(event, 'toolName')
      if (callId) this.pendingTools.set(`${threadId}:${callId}`, at)
      return
    }

    if (eventType === 'tool_execution_end') {
      const callId =
        eventString(event, 'toolCallId') ??
        eventString(event, 'tool_call_id') ??
        eventString(event, 'toolName')
      if (callId) {
        const startedAt = this.pendingTools.get(`${threadId}:${callId}`)
        if (startedAt !== undefined) {
          this.record('tool_execution', at - startedAt, at)
          this.pendingTools.delete(`${threadId}:${callId}`)
        }
      }
      return
    }

    if (eventType === 'agent_end' || eventType === 'agent_settled') {
      const turn = this.pendingTurns.get(threadId)
      if (turn) {
        this.record('agent_turn', at - turn.startedAt, at)
        this.pendingTurns.delete(threadId)
      }
    }
  }

  record(metric: PerformanceMetric, durationMs: number, at = this.now()): void {
    if (!Number.isFinite(durationMs) || durationMs < 0) return
    this.samples.push({ metric, durationMs: Math.round(durationMs), at })
    if (this.samples.length > MAX_SAMPLES) this.samples.shift()
  }

  snapshot(): Record<string, unknown> {
    const metrics: Record<string, unknown> = {}
    const names: PerformanceMetric[] = [
      'send_to_accept',
      'time_to_first_token',
      'tool_execution',
      'agent_turn',
      'overview_refresh',
      'git_review',
      'mobile_round_trip',
      'renderer_update',
    ]
    for (const metric of names) {
      const values = this.samples
        .filter((sample) => sample.metric === metric)
        .map((sample) => sample.durationMs)
      metrics[metric] = {
        count: values.length,
        lastMs: values.at(-1) ?? null,
        averageMs: values.length
          ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length)
          : null,
        p50Ms: percentile(values, 0.5),
        p95Ms: percentile(values, 0.95),
        maxMs: values.length ? Math.max(...values) : null,
      }
    }
    return { sampleCount: this.samples.length, metrics }
  }

  clear(): void {
    this.samples.length = 0
    this.pendingSends.clear()
    this.pendingTurns.clear()
    this.pendingTools.clear()
  }
}

export const performanceTracker = new PerformanceTracker()
