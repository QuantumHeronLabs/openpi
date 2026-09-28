interface LoadTarget {
  isLoading(): boolean
  once(event: 'did-finish-load', listener: () => void): unknown
}

export function afterFirstLoad(target: LoadTarget, task: () => void): void {
  let scheduled = false
  const schedule = (): void => {
    if (scheduled) return
    scheduled = true
    setImmediate(task)
  }

  if (target.isLoading()) target.once('did-finish-load', schedule)
  else schedule()
}

export class MobileStartupGate {
  private loaded = false
  private sessionReady = false
  private started = false
  private fallback: ReturnType<typeof setTimeout> | null = null

  constructor(
    private readonly task: () => void,
    private readonly fallbackMs = 5_000
  ) {}

  afterFirstLoad(target: LoadTarget, waitForSession: boolean): void {
    afterFirstLoad(target, () => {
      this.loaded = true
      if (!waitForSession || this.sessionReady) this.start()
      else this.fallback = setTimeout(() => this.start(), this.fallbackMs)
    })
  }

  onSessionReady(): void {
    this.sessionReady = true
    if (this.loaded) this.start()
  }

  private start(): void {
    if (this.started) return
    this.started = true
    if (this.fallback) clearTimeout(this.fallback)
    this.fallback = null
    this.task()
  }
}
