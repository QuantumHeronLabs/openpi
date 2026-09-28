import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import {
  classifyGatewayDispatchError,
  deterministicGatewayError,
  GatewayDispatchError,
  settleGatewayDispatchFailure,
} from '../electron/mobile/gatewayError'

describe('mobile gateway dispatch errors', () => {
  it('maps validation and explicitly typed unsupported operations to replay-safe errors', () => {
    let validationError: unknown
    try {
      z.string().parse(1)
    } catch (error) {
      validationError = error
    }
    expect(classifyGatewayDispatchError(validationError)).toMatchObject({
      code: 'invalid_request',
      outcome: 'deterministic',
    })
    expect(
      classifyGatewayDispatchError(
        deterministicGatewayError(
          'internal_unavailable',
          'This Desktop version does not support that action.'
        )
      )
    ).toMatchObject({
      code: 'internal_unavailable',
      outcome: 'deterministic',
    })
    expect(classifyGatewayDispatchError(new Error('operation is not implemented'))).toMatchObject({
      code: 'internal_unavailable',
      outcome: 'uncertain',
    })
  })

  it('preserves explicit deterministic errors and leaves unknown execution outcomes unreplayable', () => {
    const explicit = deterministicGatewayError('stale_thread', 'The chat changed on Desktop.')
    expect(classifyGatewayDispatchError(explicit)).toBe(explicit)
    expect(classifyGatewayDispatchError(new Error('transport reset after dispatch'))).toMatchObject(
      {
        code: 'internal_unavailable',
        outcome: 'uncertain',
      }
    )
    expect(explicit).toBeInstanceOf(GatewayDispatchError)
  })

  it('treats known controller precondition failures as deterministic', () => {
    for (const message of [
      'active chats must be archived from Desktop',
      'thread management unavailable',
      'compact is available while the chat is idle',
    ]) {
      expect(classifyGatewayDispatchError(new Error(message))).toMatchObject({
        code: 'invalid_request',
        outcome: 'deterministic',
      })
    }
  })

  it('stores deterministic envelopes for replay and marks only unknown outcomes uncertain', () => {
    const completed: unknown[] = []
    const uncertain: string[] = []
    const ledger = {
      completeRequest: (_deviceId: string, _requestId: string, response: unknown) =>
        completed.push(response),
      markRequestUncertain: (_deviceId: string, requestId: string) => uncertain.push(requestId),
    }
    const base = {
      deviceId: 'device-1',
      requestId: 'request-1',
      protocolVersion: 2 as const,
      serverInstanceId: 'server-1',
    }
    const deterministic = settleGatewayDispatchFailure(ledger, {
      ...base,
      error: deterministicGatewayError(
        'internal_unavailable',
        'This Desktop version does not support that action.'
      ),
    })
    expect(deterministic).toMatchObject({
      replayable: true,
      envelope: { kind: 'error', payload: { code: 'internal_unavailable' } },
    })
    expect(completed).toEqual([deterministic.envelope])
    expect(uncertain).toEqual([])

    const unknown = settleGatewayDispatchFailure(ledger, {
      ...base,
      requestId: 'request-2',
      error: new Error('private transport detail'),
    })
    expect(unknown).toMatchObject({
      replayable: false,
      envelope: { kind: 'error', payload: { code: 'internal_unavailable' } },
    })
    expect(JSON.stringify(unknown.envelope)).not.toContain('private transport detail')
    expect(uncertain).toEqual(['request-2'])
  })
})
