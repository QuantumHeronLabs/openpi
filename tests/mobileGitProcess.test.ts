import type { ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { GitLock } from '../electron/git/gitLock'
import { GitReadError } from '../electron/mobile/gitErrors'
import { waitForMobileGitProcess } from '../electron/mobile/gitProcess'

class DelayedGitChild extends EventEmitter {
  readonly stdout = new PassThrough()
  readonly stderr = new PassThrough()
  readonly stdin = new PassThrough()
  readonly kill = vi.fn(() => true)
}

afterEach(() => {
  vi.useRealTimers()
})

describe('mobile Git process settlement', () => {
  it('retains a mutation lock after timeout until the Git child closes', async () => {
    vi.useFakeTimers()
    const child = new DelayedGitChild()
    const lock = new GitLock()
    const cwd = '/tmp/mobile-git-process-settlement'
    const first = lock.run(
      cwd,
      () => waitForMobileGitProcess(child as unknown as ChildProcess, 1024),
      {
        waitForSettlement: true,
      }
    )
    const firstOutcome = first.then(
      () => ({ kind: 'resolved' as const }),
      (error: unknown) => ({ kind: 'rejected' as const, error })
    )
    let secondStarted = false
    const second = lock.run(cwd, async () => {
      secondStarted = true
    })

    await vi.runAllTimersAsync()
    expect(child.kill).toHaveBeenCalledOnce()
    expect(secondStarted).toBe(false)
    expect(lock.hasPending(cwd)).toBe(true)

    child.emit('close', null)
    const outcome = await firstOutcome
    if (outcome.kind !== 'rejected') throw new Error('Expected the timed-out Git command to fail')
    expect(outcome.error).toBeInstanceOf(GitReadError)
    if (!(outcome.error instanceof GitReadError)) throw new Error('Expected a typed Git failure')
    expect(outcome.error.code).toBe('project_unavailable')
    await second
    expect(secondStarted).toBe(true)
  })
})
