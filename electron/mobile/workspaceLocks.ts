/** Serializes main-owned saves for one project resource without exposing workspace state. */
export class MobileWorkspaceWriteLocks {
  private readonly locks = new Map<string, Promise<void>>()

  async exclusive<T>(key: string, action: () => Promise<T>): Promise<T> {
    const prior = this.locks.get(key) ?? Promise.resolve()
    let release: () => void = () => undefined
    const current = new Promise<void>((resolve) => {
      release = resolve
    })
    const queued = prior.then(() => current)
    this.locks.set(key, queued)
    await prior
    try {
      return await action()
    } finally {
      release()
      if (this.locks.get(key) === queued) this.locks.delete(key)
    }
  }
}
