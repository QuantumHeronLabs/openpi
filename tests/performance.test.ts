import { describe, expect, it } from 'vitest'
import { PerformanceTracker } from '../electron/services/performance'

describe('performance instrumentation', () => {
  it('correlates send, first token, tool, and turn timings without payloads', () => {
    const tracker = new PerformanceTracker()
    tracker.beginSend('thread-opaque', 100)
    tracker.observeSessionEvent('thread-opaque', { type: 'agent_start' }, 125)
    tracker.observeSessionEvent(
      'thread-opaque',
      { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'secret' } },
      150
    )
    tracker.observeSessionEvent(
      'thread-opaque',
      { type: 'tool_execution_start', toolCallId: 'call-opaque', toolName: 'read' },
      175
    )
    tracker.observeSessionEvent(
      'thread-opaque',
      { type: 'tool_execution_end', toolCallId: 'call-opaque', toolName: 'read' },
      225
    )
    tracker.observeSessionEvent('thread-opaque', { type: 'agent_end' }, 300)

    const snapshot = tracker.snapshot() as {
      sampleCount: number
      metrics: Record<string, { count: number; lastMs: number | null }>
    }
    expect(snapshot.sampleCount).toBe(4)
    expect(snapshot.metrics.send_to_accept.lastMs).toBe(25)
    expect(snapshot.metrics.time_to_first_token.lastMs).toBe(25)
    expect(snapshot.metrics.tool_execution.lastMs).toBe(50)
    expect(snapshot.metrics.agent_turn.lastMs).toBe(175)
    expect(JSON.stringify(snapshot)).not.toContain('secret')
  })

  it('bounds retained samples and reports mobile and refresh timings', () => {
    const tracker = new PerformanceTracker()
    for (let index = 0; index < 600; index += 1)
      tracker.record(index % 2 === 0 ? 'mobile_round_trip' : 'overview_refresh', index)

    const snapshot = tracker.snapshot() as { sampleCount: number }
    expect(snapshot.sampleCount).toBe(500)
  })
})
