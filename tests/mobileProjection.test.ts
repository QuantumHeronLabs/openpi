import { describe, expect, it } from 'vitest'
import { MobileProjection } from '../electron/mobile/projection'

describe('MobileProjection', () => {
  it('drops stale epochs and emits bounded sanitized state', () => {
    const projection = new MobileProjection()
    expect(projection.applyEvent('thread-opaque-123456', 2, { type: 'agent_start' })).toBe(true)
    expect(projection.applyEvent('thread-opaque-123456', 1, { type: 'agent_settled' })).toBe(false)
    projection.applyEvent('thread-opaque-123456', 2, {
      type: 'message_end',
      message: { role: 'assistant', content: 'See C:\\Users\\cwade\\private\\file.ts' },
    })
    const snapshot = projection.snapshot('thread-opaque-123456')
    expect(snapshot.publicStatus).toBe('working')
    expect(snapshot.epoch).toBe(2)
    expect(snapshot.messages.at(-1)?.text).not.toContain('C:\\Users')
  })

  it('maps terminal and error events to the four public states', () => {
    const projection = new MobileProjection()
    projection.applyEvent('thread-opaque-123456', 0, { type: 'agent_start' })
    expect(projection.snapshot('thread-opaque-123456').publicStatus).toBe('working')
    projection.applyEvent('thread-opaque-123456', 0, { type: 'agent_settled' })
    expect(projection.snapshot('thread-opaque-123456').publicStatus).toBe('ready_to_review')
    projection.applyEvent('thread-opaque-123456', 0, { type: 'session_error' })
    expect(projection.snapshot('thread-opaque-123456').publicStatus).toBe('could_not_finish')
  })

  it('projects and clears a versioned Run input request', () => {
    const projection = new MobileProjection()
    projection.setPendingInput('thread-opaque-123456', 'Choose a target', 'run', 7)
    expect(projection.snapshot('thread-opaque-123456')).toMatchObject({
      publicStatus: 'needs_input',
      pendingInput: { kind: 'run', prompt: 'Choose a target', expectedRunStateVersion: 7 },
    })
    projection.clearPendingInput('thread-opaque-123456')
    expect(projection.snapshot('thread-opaque-123456').pendingInput).toBeUndefined()
  })

  it('invalidates row action contexts after management operations', () => {
    const projection = new MobileProjection()
    expect(projection.snapshot('thread-opaque-123456').revision).toBe(0)
    projection.touch('thread-opaque-123456')
    expect(projection.snapshot('thread-opaque-123456').revision).toBe(1)
  })
})
