import type { MobileV2Request } from '../../src/lib/mobile/v2'
import type { RunState } from '../../src/lib/runs'
import type { RunManager } from '../runs/manager'

export type MobileControlMode = 'after_tool' | 'now'

export interface MobileControlSnapshot {
  paused: boolean
  mode: MobileControlMode | null
  epoch: number
  pausedAt: string | null
  pausedRunCount: number
}

const NEW_WORK_OPS = new Set<MobileV2Request['payload']['op']>([
  'thread.create',
  'thread.prompt',
  'thread.follow_up',
  'thread.steer',
  'goal.start',
  'side.create',
  'side.send_to_parent',
])

/** Process-scoped global mobile safety control. It resets closed on Desktop restart. */
export class MobileGlobalControl {
  private paused = false
  private mode: MobileControlMode | null = null
  private epoch = 0
  private pausedAt: string | null = null
  private globallyPausedRunIds = new Set<string>()

  snapshot(): MobileControlSnapshot {
    return {
      paused: this.paused,
      mode: this.mode,
      epoch: this.epoch,
      pausedAt: this.pausedAt,
      pausedRunCount: this.globallyPausedRunIds.size,
    }
  }

  pauseAll(mode: MobileControlMode, runs: RunManager): MobileControlSnapshot {
    this.paused = true
    this.mode = mode
    this.epoch += 1
    this.pausedAt = new Date().toISOString()
    this.globallyPausedRunIds = new Set(runs.pauseAll(mode).map((run) => run.id))
    return this.snapshot()
  }

  resumeAll(runs: RunManager): MobileControlSnapshot {
    const runIds = [...this.globallyPausedRunIds]
    this.paused = false
    this.mode = null
    this.epoch += 1
    this.pausedAt = null
    this.globallyPausedRunIds.clear()
    for (const runId of runIds) {
      const current = runs.list().find((run) => run.id === runId)
      if (!current || current.lifecycle === 'terminal' || current.lifecycle === 'active') continue
      try {
        runs.resume(runId, current.stateVersion)
      } catch {
        // A run can legitimately settle or become stale while the approval is being entered.
      }
    }
    return this.snapshot()
  }

  blocks(op: MobileV2Request['payload']['op']): boolean {
    return this.paused && NEW_WORK_OPS.has(op)
  }

  isGloballyPaused(run: RunState): boolean {
    return this.globallyPausedRunIds.has(run.id)
  }
}
