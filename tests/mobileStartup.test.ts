import { describe, expect, it, vi } from 'vitest'
import { afterFirstLoad, MobileStartupGate } from '../electron/mobile/startup'

function flushImmediate(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

describe('deferred mobile startup', () => {
  it('waits for the first renderer load and runs only once', async () => {
    let listener: (() => void) | undefined
    const target = {
      isLoading: vi.fn(() => true),
      once: vi.fn((_event: 'did-finish-load', next: () => void) => {
        listener = next
        return target as never
      }),
    }
    const task = vi.fn()

    afterFirstLoad(target, task)
    expect(task).not.toHaveBeenCalled()
    listener?.()
    listener?.()
    await flushImmediate()

    expect(target.once).toHaveBeenCalledWith('did-finish-load', expect.any(Function))
    expect(task).toHaveBeenCalledTimes(1)
  })

  it('queues startup when the renderer already finished loading', async () => {
    const target = {
      isLoading: vi.fn(() => false),
      once: vi.fn(() => target as never),
    }
    const task = vi.fn()

    afterFirstLoad(target, task)
    expect(task).not.toHaveBeenCalled()
    await flushImmediate()

    expect(target.once).not.toHaveBeenCalled()
    expect(task).toHaveBeenCalledTimes(1)
  })

  it('lets session resume win while retaining a bounded fallback', async () => {
    vi.useFakeTimers()
    const target = {
      isLoading: vi.fn(() => false),
      once: vi.fn(() => target as never),
    }
    const task = vi.fn()
    const gate = new MobileStartupGate(task, 5_000)

    gate.afterFirstLoad(target, true)
    await vi.runAllTimersAsync()
    expect(task).toHaveBeenCalledTimes(1)

    const resumedTask = vi.fn()
    const resumedGate = new MobileStartupGate(resumedTask, 5_000)
    resumedGate.afterFirstLoad(target, true)
    await vi.advanceTimersByTimeAsync(0)
    resumedGate.onSessionReady()
    resumedGate.onSessionReady()

    expect(resumedTask).toHaveBeenCalledTimes(1)
    vi.useRealTimers()
  })
})
