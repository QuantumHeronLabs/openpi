import { describe, expect, it, vi } from 'vitest'
import { registerMobileAccessIpc } from '../electron/ipc/mobile'
import { registerMobileApprovalIpc } from '../electron/ipc/mobileApproval'
import { IPC } from '../src/lib/ipc'
import { mobileOptionalScopeValues } from '../src/lib/mobile/v2Scopes'

describe('mobile access IPC', () => {
  it('registers validated status, pairing, settings, and revoke handlers', async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    const service = {
      status: vi.fn(() => ({
        enabled: false,
        running: false,
        address: null,
        addresses: [],
        port: 8788 as const,
        lastError: null,
        devices: [
          {
            deviceId: '11111111-1111-4111-8111-111111111111',
            displayName: 'Phone',
            revoked: false,
            lastSeenAt: null,
            editorScopes: [...mobileOptionalScopeValues],
          },
        ],
      })),
      setSettings: vi.fn(async () => service.status()),
      createPairing: vi.fn(async () => ({
        payload: '{}',
        qrDataUrl: 'data:image/png;base64,abc',
        endpoint: 'ws://100.64.1.2:8788/mobile/v1',
        expiresAt: new Date().toISOString(),
      })),
      revoke: vi.fn(() => service.status()),
      issueEditorGrant: vi.fn(async () => service.status()),
      removeEditorGrant: vi.fn(() => service.status()),
      resetEditorGrantKey: vi.fn(() => service.status()),
    }
    registerMobileAccessIpc({
      ipcMain: {
        handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
          handlers.set(channel, handler),
      } as never,
      getMobileAccess: () => service,
    })
    expect(handlers.size).toBe(7)
    expect(await handlers.get(IPC.MOBILE_ACCESS_STATUS)?.()).toMatchObject({ port: 8788 })
    expect(await handlers.get(IPC.MOBILE_ACCESS_PAIR)?.()).toMatchObject({
      endpoint: expect.any(String),
    })
    await handlers.get(IPC.MOBILE_ACCESS_PAIR)?.({}, { version: 2 })
    await handlers.get(IPC.MOBILE_ACCESS_SET)?.({}, { enabled: false, address: null })
    await handlers.get(IPC.MOBILE_ACCESS_REVOKE)?.(
      {},
      { deviceId: '11111111-1111-4111-8111-111111111111' }
    )
    expect(service.setSettings).toHaveBeenCalled()
    expect(service.createPairing).toHaveBeenCalledWith(2)
    expect(service.revoke).toHaveBeenCalled()
    await handlers.get(IPC.MOBILE_ACCESS_EDITOR_GRANT)?.(
      {},
      {
        deviceId: '11111111-1111-4111-8111-111111111111',
        bundle: 'editor_read',
      }
    )
    expect(service.issueEditorGrant).toHaveBeenCalled()
  })
})

describe('mobile approval IPC', () => {
  it('validates safe approval actions and delegates to the main queue', async () => {
    const handlers = new Map<string, (...args: unknown[]) => unknown>()
    const item = {
      approvalId: '11111111-1111-4111-8111-111111111111',
      requestId: '22222222-2222-4222-8222-222222222222',
      deviceId: '33333333-3333-4333-8333-333333333333',
      threadId: '44444444-4444-4444-8444-444444444444',
      epoch: 1,
      toolName: 'bash',
      toolCallId: 'tool-1',
      operationHash: 'a'.repeat(64),
      reason: 'Needs desktop approval.',
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      state: 'pending' as const,
    }
    const queue = {
      listPending: vi.fn(() => [item]),
      approve: vi.fn(() => true),
      deny: vi.fn(() => true),
    }
    registerMobileApprovalIpc({
      ipcMain: {
        handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
          handlers.set(channel, handler),
      } as never,
      getQueue: () => queue as never,
    })
    expect(await handlers.get(IPC.MOBILE_APPROVAL_LIST)?.()).toEqual([item])
    const action = { approvalId: item.approvalId, operationHash: item.operationHash }
    expect(await handlers.get(IPC.MOBILE_APPROVAL_APPROVE)?.({}, action)).toBe(true)
    expect(queue.approve).toHaveBeenCalledWith(item.approvalId, item.operationHash)
    expect(await handlers.get(IPC.MOBILE_APPROVAL_DENY)?.({}, action)).toBe(true)
    expect(queue.deny).toHaveBeenCalledWith(item.approvalId, item.operationHash)
    expect(() =>
      handlers.get(IPC.MOBILE_APPROVAL_APPROVE)?.({}, { ...action, operationHash: 'bad' })
    ).toThrow()
  })
})
