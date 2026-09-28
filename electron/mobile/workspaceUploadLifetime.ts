/** Owns idle upload timers and awaits their cleanup during a graceful service shutdown. */
export class MobileWorkspaceUploadLifetime {
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly cleanupTasks = new Set<Promise<void>>()
  private closeTask: Promise<void> | null = null
  private isClosed = false
  private activeOperations = 0
  private resolveOperations: (() => void) | null = null

  get closed(): boolean {
    return this.isClosed
  }

  acquire(): (() => void) | null {
    if (this.isClosed) return null
    this.activeOperations += 1
    let released = false
    return () => {
      if (released) return
      released = true
      this.activeOperations -= 1
      if (this.activeOperations === 0) this.resolveOperations?.()
    }
  }

  schedule(uploadId: string, expiresAt: number, expire: () => Promise<void>): void {
    if (this.isClosed) return
    this.cancel(uploadId)
    const timer = setTimeout(
      () => {
        this.timers.delete(uploadId)
        this.track(Promise.resolve().then(expire))
      },
      Math.max(0, expiresAt - Date.now())
    )
    timer.unref?.()
    this.timers.set(uploadId, timer)
  }

  cancel(uploadId: string): void {
    const timer = this.timers.get(uploadId)
    if (timer) clearTimeout(timer)
    this.timers.delete(uploadId)
  }

  track(task: Promise<void>): void {
    this.cleanupTasks.add(task)
    void task.then(
      () => this.cleanupTasks.delete(task),
      () => this.cleanupTasks.delete(task)
    )
  }

  async close(cleanup: () => Promise<void>): Promise<void> {
    if (this.closeTask) return this.closeTask
    this.isClosed = true
    for (const timer of this.timers.values()) clearTimeout(timer)
    this.timers.clear()
    const active = Promise.resolve().then(async () => {
      await this.waitForOperations()
      await cleanup()
    })
    this.track(active)
    this.closeTask = (async () => {
      await active
      await Promise.all([...this.cleanupTasks])
    })()
    return this.closeTask
  }

  private async waitForOperations(): Promise<void> {
    if (this.activeOperations === 0) return
    await new Promise<void>((resolve) => {
      this.resolveOperations = resolve
    })
    this.resolveOperations = null
  }
}
