import { WorkspaceWriteError } from './workspaceWriteError'

/** Stops new save work and drains already admitted operations before store teardown. */
export class MobileWorkspaceWriteLifecycle {
  private closeTask: Promise<void> | null = null
  private isClosed = false
  private activeOperations = 0
  private resolveOperations: (() => void) | null = null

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

  async close(): Promise<void> {
    if (this.closeTask) return this.closeTask
    this.isClosed = true
    this.closeTask = this.waitForOperations()
    return this.closeTask
  }

  assertOpen(): void {
    if (this.isClosed) throw new WorkspaceWriteError('internal_unavailable')
  }

  private async waitForOperations(): Promise<void> {
    if (this.activeOperations === 0) return
    await new Promise<void>((resolve) => {
      this.resolveOperations = resolve
    })
    this.resolveOperations = null
  }
}
