import { describe, expect, it } from 'vitest'
import { type Client, withinRate } from '../electron/mobile/gatewaySupport'

function client(): Client {
  return {
    socket: {} as Client['socket'],
    device: {} as Client['device'],
    protocolVersion: 1,
    connectionId: 'test-connection',
    subscriptions: new Set(),
    seen: new Map(),
    windowStarted: Date.now(),
    requestCount: 0,
    mutationCount: 0,
  }
}

describe('mobile request rate limits', () => {
  it('does not spend the mutation bucket on discovery or thread opens', () => {
    const value = client()
    for (let index = 0; index < 20; index += 1) expect(withinRate(value, 'thread.open')).toBe(true)
    expect(value.mutationCount).toBe(0)
  })

  it('limits prompt-like mutations separately from general requests', () => {
    const value = client()
    for (let index = 0; index < 10; index += 1)
      expect(withinRate(value, 'thread.prompt')).toBe(true)
    expect(withinRate(value, 'thread.prompt')).toBe(false)
    expect(withinRate(value, 'thread.open')).toBe(true)
  })

  it('still caps all requests at sixty per minute', () => {
    const value = client()
    for (let index = 0; index < 60; index += 1) expect(withinRate(value, 'thread.open')).toBe(true)
    expect(withinRate(value, 'thread.open')).toBe(false)
  })

  it('uses a separate bounded byte and chunk quota for workspace save uploads', () => {
    const value = client()
    for (let index = 0; index < 64; index += 1)
      expect(withinRate(value, 'workspace.file.save.chunk', 32 * 1024)).toBe(true)
    expect(withinRate(value, 'workspace.file.save.chunk', 32 * 1024)).toBe(false)
    expect(value.requestCount).toBe(0)
    expect(value.mutationCount).toBe(0)
    expect(withinRate(value, 'thread.open')).toBe(true)
  })
})
