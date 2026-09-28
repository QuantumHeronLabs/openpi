import { randomUUID } from 'node:crypto'
import type { InlineExtension } from '@earendil-works/pi-coding-agent'
import { classifyRemoteTool, remoteOperationHash } from '../mobile/policy'
import type { RemotePolicyRequest, RemoteTurnContext } from './sidecarTypes'

export type RemoteApprovalHandler = (request: RemotePolicyRequest) => Promise<boolean>

/** First-party pre-execution guard for mobile-origin turns. */
export function createRemotePolicyExtension(
  getOrigin: () => RemoteTurnContext | null,
  requestApproval?: RemoteApprovalHandler
): InlineExtension {
  return {
    name: 'openpi-remote-policy',
    factory: (pi) => {
      pi.on('tool_call', async (event) => {
        const context = getOrigin()
        if (!context) return
        const decision = classifyRemoteTool(
          event.toolName,
          event.input,
          context.workspaceTrusted,
          context.mode
        )
        if (decision.action === 'block') return { block: true, reason: decision.reason }
        if (!requestApproval) return { block: true, reason: decision.reason }
        const approved = await requestApproval({
          requestId: randomUUID(),
          context,
          toolName: event.toolName,
          toolCallId: event.toolCallId,
          operationHash: remoteOperationHash(event.toolName, event.input),
          reason: decision.reason,
          input: event.input,
        })
        return approved ? undefined : { block: true, reason: decision.reason }
      })
    },
  }
}
