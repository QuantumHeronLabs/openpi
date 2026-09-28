import path from 'node:path'

/**
 * Per-cwd mutex for serializing git CLI operations. Git's index is not safe
 * to mutate from concurrent processes, so any operation that touches the
 * index (stage/unstage/revert/apply) must run sequentially per repo.
 *
 * Operations on different cwds run concurrently. Operations on the same cwd
 * queue up. The lock is reference-counted via a chain: each call attaches
 * to the previous chain and removes itself when it settles.
 *
 * `run()` uses a soft timeout by default so a hung read cannot hold the lock
 * forever. Mutations opt into settlement mode so the chain remains held until
 * their Git process has actually stopped.
 */
export class GitLock {
  private chains = new Map<string, Promise<unknown>>()
  private readonly defaultTimeoutMs: number

  constructor(options: { defaultTimeoutMs?: number } = {}) {
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 60_000
  }

  /**
   * Run `fn` under the per-cwd lock. Concurrent calls with the same cwd
   * serialize; different cwds run in parallel.
   */
  run<T>(
    cwd: string,
    fn: () => Promise<T>,
    options: { timeoutMs?: number; waitForSettlement?: boolean } = {}
  ): Promise<T> {
    const key = this.normalize(cwd)
    const prev = this.chains.get(key) ?? Promise.resolve()
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs

    // A soft timeout releases the chain before an uncooperative closure settles.
    // Callers that can mutate the index must instead retain the lock until their
    // work has actually stopped, so no later Git mutation can overlap it.
    const work = prev.then(() =>
      options.waitForSettlement ? fn() : this.withTimeout(fn, timeoutMs, key)
    )

    const cleanup = () => {
      if (this.chains.get(key) === tracked) {
        this.chains.delete(key)
      }
    }
    const tracked = work.then(
      () => {
        cleanup()
      },
      () => {
        cleanup()
      }
    )
    this.chains.set(key, tracked)

    return work
  }

  private withTimeout<T>(fn: () => Promise<T>, timeoutMs: number, key: string): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let settled = false
      const settle = (action: () => void) => {
        if (settled) return
        settled = true
        action()
      }
      const timer = setTimeout(() => {
        settle(() => reject(new Error(`git operation timed out after ${timeoutMs}ms (cwd=${key})`)))
      }, timeoutMs)

      // The .then(...) call below returns a new Promise. We don't keep a
      // reference to it (settle handles resolve/reject on the outer Promise).
      // Attach a no-op .catch so Node never flags it as unhandled, e.g. when
      // `fn()` rejects AFTER the outer has already settled via the timeout
      // branch and the onRejected tries to re-reject an already-rejected
      // Promise.
      fn()
        .then(
          (v) =>
            settle(() => {
              clearTimeout(timer)
              resolve(v)
            }),
          (err) =>
            settle(() => {
              clearTimeout(timer)
              reject(err instanceof Error ? err : new Error(String(err)))
            })
        )
        .catch(() => {
          /* swallowed - the outer Promise was already settled by `settle` */
        })
    })
  }

  private normalize(cwd: string): string {
    if (!cwd) return cwd
    try {
      const normalized = path.resolve(cwd)
      return process.platform === 'win32' ? normalized.toLowerCase() : normalized
    } catch {
      return cwd
    }
  }

  /**
   * Test/diagnostics helper: returns true if there are pending operations
   * on the given cwd (after normalization).
   */
  hasPending(cwd: string): boolean {
    return this.chains.has(this.normalize(cwd))
  }

  /**
   * Wait for all pending operations to settle. Useful in tests or graceful
   * shutdown paths.
   */
  async drain(): Promise<void> {
    while (this.chains.size > 0) {
      const pending = Array.from(this.chains.values())
      await Promise.allSettled(pending)
    }
  }
}

/**
 * Process-wide singleton. Most call sites want the same lock.
 */
export const gitLock = new GitLock()

/**
 * Convenience wrapper around the singleton.
 */
export function withGitLock<T>(
  cwd: string,
  fn: () => Promise<T>,
  options?: { timeoutMs?: number; waitForSettlement?: boolean }
): Promise<T> {
  return gitLock.run(cwd, fn, options)
}

/** Index, worktree, and ref mutations retain the shared lock until their child work settles. */
export function withGitMutationLock<T>(cwd: string, fn: () => Promise<T>): Promise<T> {
  return gitLock.run(cwd, fn, { waitForSettlement: true })
}
