import { describe, expect, it } from 'vitest'
import { closeMobileWorkspaceBeforeStore } from '../electron/mobile/workspaceShutdown'

describe('mobile workspace shutdown', () => {
  it('waits for staged-source cleanup before closing the durable store', async () => {
    const order: string[] = []
    const barrier: { release: (() => void) | null } = { release: null }
    const workspace = {
      close: async () => {
        order.push('workspace-start')
        await new Promise<void>((resolve) => {
          barrier.release = resolve
        })
        order.push('workspace-finish')
      },
    }
    const store = { close: () => order.push('store-close') }
    const shutdown = closeMobileWorkspaceBeforeStore(workspace, store)
    expect(order).toEqual(['workspace-start'])
    const release = barrier.release
    if (!release) throw new Error('workspace close did not start')
    release()
    await shutdown
    expect(order).toEqual(['workspace-start', 'workspace-finish', 'store-close'])
  })
})
