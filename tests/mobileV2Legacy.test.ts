import { randomUUID } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import { dispatchMobileV2Legacy } from '../electron/mobile/v2Legacy'
import { mobileV2RequestSchema } from '../src/lib/mobile/v2'

const threadId = '11111111-1111-4111-8111-111111111111'

function request(payload: unknown) {
  return mobileV2RequestSchema.parse({
    protocolVersion: 2,
    kind: 'request',
    requestId: randomUUID(),
    threadId,
    payload,
  })
}

function deps(dispatch = vi.fn(async () => ({ accepted: true }))) {
  const touch = vi.fn()
  return {
    dispatch,
    touch,
    value: {
      store: {} as never,
      controller: { dispatch } as never,
      getProjection: () => ({ touch }) as never,
      getProjects: () => [],
      getPinnedSessionPaths: () => new Set<string>(),
      syncIndex: vi.fn(),
    },
  }
}

describe('mobile v2 legacy dispatch', () => {
  it('forwards attachment-bearing prompt intents to the native controller', async () => {
    const fixture = deps()
    const attachmentId = randomUUID()

    await dispatchMobileV2Legacy(
      fixture.value,
      { deviceId: 'device-1' } as never,
      request({ op: 'thread.prompt', text: 'Review this file.', attachmentIds: [attachmentId] })
    )

    expect(fixture.dispatch).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        protocolVersion: 1,
        threadId,
        payload: { op: 'thread.prompt', text: 'Review this file.', attachmentIds: [attachmentId] },
      })
    )
  })

  it('invalidates the v2 action context after an accepted management action', async () => {
    const fixture = deps()

    await dispatchMobileV2Legacy(
      fixture.value,
      { deviceId: 'device-1' } as never,
      request({ op: 'thread.rename', title: 'Renamed remotely' })
    )

    expect(fixture.touch).toHaveBeenCalledWith(threadId)
  })

  it('does not invalidate the action context when the controller rejects a mutation', async () => {
    const fixture = deps(vi.fn(async () => Promise.reject(new Error('stale thread revision'))))

    await expect(
      dispatchMobileV2Legacy(
        fixture.value,
        { deviceId: 'device-1' } as never,
        request({ op: 'thread.compact' })
      )
    ).rejects.toThrow('stale thread revision')

    expect(fixture.touch).not.toHaveBeenCalled()
  })
})
