import { describe, expect, it } from 'vitest'
import { mobileGatewayReplayOwner } from '../electron/mobile/gateway'
import { recoverDedicatedV2Request } from '../electron/mobile/gatewayRecovery'
import type { MobileGatewayRecovery } from '../electron/mobile/gatewaySupport'
import type { MobileDevice } from '../electron/mobile/store'
import type { MobileEnvelope, MobileErrorCode } from '../src/lib/mobile'
import type { MobileV2Request } from '../src/lib/mobile/v2'

const device: MobileDevice = {
  deviceId: 'c1111111-1111-4111-8111-111111111111',
  displayName: 'Recovery phone',
  scopes: ['git:read', 'git:stage'],
  revoked: false,
  lastSeenAt: null,
}

const request: MobileV2Request = {
  protocolVersion: 2,
  kind: 'request',
  requestId: 'c2222222-2222-4222-8222-222222222222',
  payload: {
    op: 'git.stage',
    projectId: 'c3333333-3333-4333-8333-333333333333',
    changeIds: ['c4444444-4444-4444-8444-444444444444'],
    expectedStatusRevision: 'a'.repeat(64),
  },
}

function envelope(kind: 'response' | 'error', payload: unknown): MobileEnvelope {
  return {
    protocolVersion: 2,
    kind,
    requestId: request.requestId,
    serverInstanceId: 'c5555555-5555-4555-8555-555555555555',
    payload,
  }
}

function recover(recovery: MobileGatewayRecovery) {
  return recoverDedicatedV2Request({
    recover: async () => recovery,
    device,
    request,
    session: {
      connectionId: 'c6666666-6666-4666-8666-666666666666',
      clientFeatures: ['git_stage_v1'],
    },
    response: (payload) => envelope('response', payload),
    error: (code: MobileErrorCode, message: string) => envelope('error', { code, message }),
  })
}

describe('MobileGateway Git mutation replay ownership', () => {
  it('leaves completed Git mutation request IDs to their canonical mutation bindings', () => {
    expect(mobileGatewayReplayOwner(2, 'git.stage')).toBe('dedicated')
    expect(mobileGatewayReplayOwner(2, 'git.unstage')).toBe('dedicated')
    expect(mobileGatewayReplayOwner(2, 'git.commit')).toBe('dedicated')
  })

  it('does not broaden the generic cache bypass to Git reads, commit views, or unrelated requests', () => {
    expect(mobileGatewayReplayOwner(2, 'git.status')).toBe('none')
    expect(mobileGatewayReplayOwner(2, 'git.diff')).toBe('none')
    expect(mobileGatewayReplayOwner(2, 'git.commit.preview')).toBe('none')
    expect(mobileGatewayReplayOwner(2, 'git.commit.receipt')).toBe('none')
    expect(mobileGatewayReplayOwner(2, 'thread.prompt')).toBe('gateway')
    expect(mobileGatewayReplayOwner(1, 'git.stage')).toBe('gateway')
  })

  it('recovers dedicated receipts before dispatch without touching the generic ledger', async () => {
    await expect(recover({ kind: 'none' })).resolves.toBeNull()
    await expect(
      recover({
        kind: 'response',
        payload: { operation: 'stage', statusRevision: 'b'.repeat(64) },
      })
    ).resolves.toMatchObject({ kind: 'response', payload: { operation: 'stage' } })
    await expect(recover({ kind: 'unknown' })).resolves.toMatchObject({
      kind: 'error',
      payload: { code: 'request_outcome_unknown' },
    })
    await expect(
      recover({
        kind: 'error',
        code: 'invalid_request',
        message: 'The Git change request is invalid.',
      })
    ).resolves.toMatchObject({ kind: 'error', payload: { code: 'invalid_request' } })
    await expect(
      recover({
        kind: 'error',
        code: 'request_in_progress',
        message: 'This Git change is already being applied.',
      })
    ).resolves.toMatchObject({ kind: 'error', payload: { code: 'request_in_progress' } })
  })
})
