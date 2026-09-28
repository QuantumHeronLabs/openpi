import type {
  ExtensionAPI,
  ToolCallEvent,
  ToolCallEventResult,
} from '@earendil-works/pi-coding-agent'
import { describe, expect, it, vi } from 'vitest'
import { createRemotePolicyExtension } from '../electron/pi/remotePolicyExtension'
import type { RemoteTurnContext } from '../electron/pi/sidecarTypes'

function context(): RemoteTurnContext {
  return {
    origin: 'mobile',
    deviceId: 'device-1',
    requestId: 'request-1',
    threadId: 'thread-1',
    epoch: 3,
    mode: 'ask',
    workspaceTrusted: true,
  }
}

describe('mobile remote policy extension', () => {
  it('routes every tool to main and includes private input for current-grant checks', async () => {
    const handlerRef: { current: ((event: ToolCallEvent) => Promise<ToolCallEventResult>) | null } =
      {
        current: null,
      }
    const on = vi.fn(
      (event: 'tool_call', next: (value: ToolCallEvent) => Promise<ToolCallEventResult>) => {
        if (event === 'tool_call') handlerRef.current = next
      }
    )
    const approval = vi.fn(async (request) => request.toolName === 'read')
    const extension = createRemotePolicyExtension(context, approval)
    if (typeof extension === 'function') throw new Error('expected inline extension')
    await extension.factory({ on } as unknown as ExtensionAPI)
    const handler = handlerRef.current
    if (!handler) throw new Error('tool_call handler was not registered')

    const readResult = await handler({
      type: 'tool_call',
      toolName: 'read',
      toolCallId: 'call-read',
      input: { path: 'src/main.ts' },
    })
    expect(readResult).toBeUndefined()
    expect(approval).toHaveBeenCalledWith(
      expect.objectContaining({
        toolName: 'read',
        input: { path: 'src/main.ts' },
      })
    )

    const editResult = await handler({
      type: 'tool_call',
      toolName: 'edit',
      toolCallId: 'call-edit',
      input: { path: 'src/main.ts', oldText: 'a', newText: 'b' },
    })
    expect(editResult).toEqual({
      block: true,
      reason: expect.stringContaining('Needs desktop approval'),
    })
    expect(approval).toHaveBeenCalledWith(
      expect.objectContaining({
        context: context(),
        toolName: 'edit',
        toolCallId: 'call-edit',
        operationHash: expect.stringMatching(/^[a-f0-9]{64}$/),
        input: { path: 'src/main.ts', oldText: 'a', newText: 'b' },
      })
    )
    expect(on).toHaveBeenCalledWith('tool_call', expect.any(Function))
  })

  it('blocks risky tools when no approval handler is available', async () => {
    const handlerRef: { current: ((event: ToolCallEvent) => Promise<ToolCallEventResult>) | null } =
      {
        current: null,
      }
    const on = (
      event: 'tool_call',
      next: (value: ToolCallEvent) => Promise<ToolCallEventResult>
    ) => {
      if (event === 'tool_call') handlerRef.current = next
    }
    const extension = createRemotePolicyExtension(context)
    if (typeof extension === 'function') throw new Error('expected inline extension')
    await extension.factory({ on } as unknown as ExtensionAPI)
    const handler = handlerRef.current
    if (!handler) throw new Error('tool_call handler was not registered')
    await expect(
      handler({
        type: 'tool_call',
        toolName: 'bash',
        toolCallId: 'call-bash',
        input: { command: 'rm -rf .' },
      })
    ).resolves.toEqual({ block: true, reason: expect.stringContaining('Needs desktop approval') })
  })
})
