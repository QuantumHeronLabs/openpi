import { createHash } from 'node:crypto'
import { projectIdForPath } from '../../src/lib/companion'
import type { CheckoutStrategy, ManagedTask, RunState } from '../../src/lib/runs'
import type { RunControlEvent } from '../pi/runExtension'
import type { SidecarCommand } from '../pi/sidecar'
import type { LearningContext, RemoteTurnContext } from '../pi/sidecarTypes'
import { evidenceForEvent } from './evidence'
import { checkoutIdentity } from './identity'
import { progressFingerprint, reviseContract, transition } from './reducer'
import { type CreateRunInput, createRunState, timestamp } from './state'
import type { RunStore } from './store'
import {
  cleanupManagedWorktree,
  commitManagedWorktree,
  type ManagedWorktree,
  mergeManagedWorktree,
  readGitReceipt,
} from './worktree'

export class CheckoutBusyError extends Error {
  constructor() {
    super(
      'Another chat has an active Run in this checkout. Switch to that chat, wait for it to finish, or select Ask.'
    )
    this.name = 'CheckoutBusyError'
  }
}

export class RunManager {
  constructor(
    private readonly store: RunStore,
    private readonly send: (threadId: string, command: SidecarCommand) => void,
    private readonly publish: (state: RunState) => void
  ) {}

  start(input: CreateRunInput, strategy: CheckoutStrategy = 'cancel'): RunState {
    const checkoutId = checkoutIdentity(input.workspacePath)
    const existing = this.store.getByThread(input.threadId)
    if (existing && existing.lifecycle !== 'terminal') return existing
    if (this.store.hasCheckoutOwner(checkoutId)) {
      if (strategy !== 'queue') throw new CheckoutBusyError()
      const queued = transition(createRunState(input), {
        lifecycle: 'waiting',
        phase: null,
        waitingReason: 'checkout_busy',
      })
      this.save(queued, checkoutId, 'checkout_queued')
      return queued
    }
    const state = createRunState(input)
    this.save(state, checkoutId, 'started')
    return state
  }

  startManaged(
    input: CreateRunInput,
    task: ManagedWorktree,
    source: { threadId: string; sessionPath: string | null }
  ): RunState {
    const existing = this.store.getByThread(input.threadId)
    if (existing && existing.lifecycle !== 'terminal') return existing
    const state = createRunState({ ...input, workspacePath: task.worktreePath })
    const checkoutId = checkoutIdentity(task.worktreePath)
    const managedTask: ManagedTask = {
      taskId: task.taskId,
      sourceThreadId: source.threadId,
      sourceSessionPath: source.sessionPath,
      repositoryRoot: task.repositoryRoot,
      baseBranch: task.baseBranch,
      baseSha: task.baseSha,
      branch: task.branch,
      worktreePath: task.worktreePath,
      suggestedPort: task.suggestedPort,
      state: 'working',
      approvedHeadSha: null,
      approvedDiffHash: null,
      mergedHeadSha: null,
      cleanupError: null,
      environmentWarnings: task.environmentWarnings,
    }
    const managed: RunState = {
      ...state,
      projectId: projectIdForPath(task.repositoryRoot),
      workspace: {
        ...state.workspace,
        workspacePath: task.repositoryRoot,
        checkoutId,
        worktreePath: task.worktreePath,
        branch: task.branch,
        headSha: task.baseSha,
      },
      managedTask,
    }
    this.save(managed, checkoutId, 'managed_started')
    return managed
  }

  get(sessionPath: string): RunState | null {
    return this.store.getBySession(sessionPath)
  }

  list(workspacePath?: string): RunState[] {
    return this.store.list(workspacePath)
  }

  pause(runId: string, mode: 'now' | 'after_tool', expectedStateVersion: number): RunState {
    const state = this.requireState(runId, expectedStateVersion)
    if (state.lifecycle === 'terminal') throw new Error('This Run is already terminal.')
    const afterCurrentTool = mode === 'after_tool' && Object.keys(state.activeTools).length > 0
    const pausing = transition(state, {
      lifecycle: 'pausing',
      waitingReason: null,
      pauseAfterCurrentTool: afterCurrentTool,
    })
    this.save(pausing, checkoutIdentity(pausing.workspacePath), 'pause_requested')
    if (!afterCurrentTool && pausing.threadId) this.send(pausing.threadId, { type: 'abort' })
    return pausing
  }

  pauseThread(threadId: string): boolean {
    const state = this.store.getByThread(threadId)
    if (!state || state.lifecycle === 'terminal' || state.lifecycle === 'paused') return false
    const pausing = transition(state, { lifecycle: 'pausing', waitingReason: null })
    this.save(pausing, checkoutIdentity(pausing.workspacePath), 'pause_requested')
    this.send(threadId, { type: 'abort' })
    return true
  }

  pauseAll(mode: 'after_tool' | 'now'): RunState[] {
    return this.store
      .list()
      .filter((state) => state.lifecycle !== 'terminal' && state.lifecycle !== 'paused')
      .map((state) => {
        const afterCurrentTool = mode === 'after_tool' && Object.keys(state.activeTools).length > 0
        const pausing = transition(state, {
          lifecycle: 'pausing',
          waitingReason: null,
          pauseAfterCurrentTool: afterCurrentTool,
        })
        this.save(pausing, checkoutIdentity(pausing.workspacePath), 'global_pause_requested')
        if (!afterCurrentTool && pausing.threadId) this.send(pausing.threadId, { type: 'abort' })
        return pausing
      })
  }

  cancel(runId: string, expectedStateVersion: number): RunState {
    const state = this.requireState(runId, expectedStateVersion)
    if (state.lifecycle === 'terminal') return state
    if (state.threadId) this.send(state.threadId, { type: 'abort' })
    const terminal = transition(state, {
      lifecycle: 'terminal',
      terminalReason: 'cancelled',
      phase: null,
      waitingReason: null,
      activeTools: {},
    })
    this.save(terminal, checkoutIdentity(terminal.workspacePath), 'cancelled')
    return terminal
  }

  resume(runId: string, expectedStateVersion: number): RunState {
    const state = this.requireState(runId, expectedStateVersion)
    if (state.lifecycle === 'terminal')
      throw new Error('Start a new Run to continue a terminal task.')
    const threadId = state.threadId
    if (!threadId) throw new Error('This Run has no active Pi thread to resume.')
    const resumed = reviseContract(state, 'resume', '[OpenPi Run recovery — not user-authored]')
    const ready = transition(resumed, {
      lifecycle: 'continuation_queued' as const,
      phase: 'planning' as const,
      waitingReason: null,
      pendingInput: null,
      continuationCountThisCycle: 0,
    })
    this.save(ready, checkoutIdentity(ready.workspacePath), 'resumed')
    this.send(threadId, {
      type: 'prompt',
      intent: 'run',
      runContext: {
        id: ready.id,
        epoch: ready.runEpoch,
        contractVersion: ready.contractVersion,
      },
      text: '[OpenPi Run recovery — not user-authored]\nReinspect the current workspace before changing anything. Continue outstanding work only; do not repeat completed external side effects. Finish, block, or request input.',
    })
    return ready
  }

  answerInput(runId: string, answer: string, expectedStateVersion: number): RunState {
    const state = this.requireState(runId, expectedStateVersion)
    if (state.lifecycle !== 'waiting' || state.waitingReason !== 'user_input') {
      throw new Error('This Run is not waiting for user input.')
    }
    const revised = reviseContract(state, 'user_input', answer)
    const ready = transition(revised, {
      lifecycle: 'continuation_queued',
      waitingReason: null,
      pendingInput: null,
      continuationCountThisCycle: 0,
    })
    this.save(ready, checkoutIdentity(ready.workspacePath), 'input_answered')
    this.sendRunPrompt(ready, answer)
    return ready
  }

  requestChanges(
    runId: string,
    text: string,
    expectedStateVersion: number,
    origin?: RemoteTurnContext
  ): RunState {
    const state = this.requireState(runId, expectedStateVersion)
    if (state.reviewState !== 'ready') throw new Error('This Run is not ready for review changes.')
    const revised = reviseContract(state, 'request_changes', text)
    const ready = transition(revised, {
      lifecycle: 'continuation_queued',
      terminalReason: null,
      reviewState: 'changes_requested',
      waitingReason: null,
      continuationCountThisCycle: 0,
    })
    this.save(ready, checkoutIdentity(ready.workspacePath), 'changes_requested')
    this.sendRunPrompt(ready, text, origin)
    return ready
  }

  async acceptReview(runId: string, expectedStateVersion: number): Promise<RunState> {
    const state = this.requireState(runId, expectedStateVersion)
    if (state.reviewState !== 'ready') throw new Error('This Run is not ready for acceptance.')
    const receipt = await this.refreshManagedReceipt(state)
    if (receipt && (receipt.dirtyFiles.length || receipt.commitsAhead === 0 || !receipt.headSha)) {
      throw new Error('Commit all task changes before approving this Run.')
    }
    const accepted = transition(state, {
      reviewState: 'accepted',
      managedTask: state.managedTask
        ? {
            ...state.managedTask,
            state: 'approved',
            approvedHeadSha: receipt?.headSha ?? null,
            approvedDiffHash: receipt?.diffHash ?? null,
          }
        : null,
      gitReceipt: receipt ?? state.gitReceipt,
    })
    this.save(accepted, checkoutIdentity(accepted.workspacePath), 'review_accepted')
    return accepted
  }

  async merge(runId: string, expectedStateVersion: number): Promise<RunState> {
    const state = this.requireState(runId, expectedStateVersion)
    const task = state.managedTask
    if (!task || task.state !== 'approved') throw new Error('This task is not approved for merge.')
    const receipt = await readGitReceipt(task.worktreePath, task.baseSha)
    if (receipt.headSha !== task.approvedHeadSha || receipt.diffHash !== task.approvedDiffHash) {
      throw new Error('Task changed after approval. Review and approve the current commit again.')
    }
    const mergedHeadSha = await mergeManagedWorktree(task)
    const merged = transition(state, {
      managedTask: { ...task, state: 'merged', mergedHeadSha, cleanupError: null },
      gitReceipt: receipt,
    })
    this.save(merged, checkoutIdentity(merged.workspacePath), 'merged')
    const mergedTask = merged.managedTask
    if (!mergedTask) throw new Error('Managed task disappeared during merge.')
    try {
      await cleanupManagedWorktree(task)
      const cleaned = transition(merged, { managedTask: { ...mergedTask, state: 'cleaned' } })
      this.save(cleaned, checkoutIdentity(cleaned.workspacePath), 'worktree_cleaned')
      return cleaned
    } catch (error) {
      const cleanupNeeded = transition(merged, {
        managedTask: {
          ...mergedTask,
          state: 'cleanup_needed',
          cleanupError: error instanceof Error ? error.message : String(error),
        },
      })
      this.save(
        cleanupNeeded,
        checkoutIdentity(cleanupNeeded.workspacePath),
        'worktree_cleanup_failed'
      )
      return cleanupNeeded
    }
  }

  abandon(runId: string, expectedStateVersion: number): RunState {
    const state = this.requireState(runId, expectedStateVersion)
    if (!state.managedTask) throw new Error('This Run has no managed worktree.')
    const abandoned = transition(state, {
      managedTask: { ...state.managedTask, state: 'abandoned' },
    })
    this.save(abandoned, checkoutIdentity(abandoned.workspacePath), 'abandoned')
    return abandoned
  }

  async cleanup(runId: string, expectedStateVersion: number): Promise<RunState> {
    const state = this.requireState(runId, expectedStateVersion)
    if (!state.managedTask) throw new Error('This Run has no managed worktree.')
    await cleanupManagedWorktree(state.managedTask)
    const cleaned = transition(state, {
      managedTask: { ...state.managedTask, state: 'cleaned', cleanupError: null },
    })
    this.save(cleaned, checkoutIdentity(cleaned.workspacePath), 'worktree_cleaned')
    return cleaned
  }

  async refreshReceipt(runId: string, expectedStateVersion: number): Promise<RunState> {
    const state = this.requireState(runId, expectedStateVersion)
    const receipt = await this.refreshManagedReceipt(state)
    const refreshed = transition(state, { gitReceipt: receipt ?? state.gitReceipt })
    this.save(refreshed, checkoutIdentity(refreshed.workspacePath), 'git_receipt_refreshed')
    return refreshed
  }

  async commitManaged(runId: string, expectedStateVersion: number): Promise<RunState> {
    const state = this.requireState(runId, expectedStateVersion)
    if (!state.managedTask || state.reviewState !== 'ready') {
      throw new Error('Only a managed Run ready for review can be committed.')
    }
    const receipt = await commitManagedWorktree(
      state.managedTask,
      `Complete OpenPi Run ${state.managedTask.taskId}`
    )
    const committed = transition(state, { gitReceipt: receipt })
    this.save(committed, checkoutIdentity(committed.workspacePath), 'task_committed')
    return committed
  }

  generateLearnings(runId: string, expectedStateVersion: number): RunState {
    const state = this.requireState(runId, expectedStateVersion)
    const context = qualifyLearningContext(state)
    if (!context) throw new Error('This Run is not eligible for learning extraction.')
    if (!state.threadId) throw new Error('This Run no longer has a visible Pi chat.')
    const attempt = this.store.beginLearningAttempt({
      key: learningAttemptKey(state),
      runId: state.id,
      receiptHash: state.gitReceipt?.diffHash ?? '',
      contractVersion: state.contractVersion,
    })
    if (attempt === 'active')
      throw new Error('Learning generation is already in progress for this Run.')
    if (attempt === 'submitted')
      throw new Error('Learnings for this accepted Run were already submitted for review.')
    this.send(state.threadId, { type: 'set_learning_context', context })
    this.send(state.threadId, {
      type: 'prompt',
      text: `Review the accepted Run evidence now available in your context. Identify up to two durable project learnings, or explain why none are reusable. Submit the result with openpi_submit_run_learnings.`,
    })
    return state
  }

  submitLearnings(
    runId: string,
    submission: import('../../src/lib/projectLearning').RunLearningSubmission
  ): void {
    const state = this.store.list().find((item) => item.id === runId)
    if (!state || this.store.activeLearningAttempt(runId) !== learningAttemptKey(state))
      throw new Error('No active learning attempt is available for this Run.')
    const context = qualifyLearningContext(state)
    if (!context || submission.contractVersion !== context.contractVersion)
      throw new Error('The Run no longer matches the accepted learning contract.')
  }

  completeLearningSubmission(runId: string, succeeded: boolean, detail: string): void {
    const key = this.store.activeLearningAttempt(runId)
    if (key) this.store.finishLearningAttempt(key, succeeded ? 'submitted' : 'failed', detail)
  }

  learningSettled(threadId: string, reason: string): void {
    const state = this.store.getByThread(threadId)
    if (!state) return
    const key = this.store.activeLearningAttempt(state.id)
    if (key) this.store.finishLearningAttempt(key, 'failed', reason)
  }

  learningContext(runId: string): LearningContext | null {
    const state = this.store.list().find((item) => item.id === runId)
    return state ? qualifyLearningContext(state) : null
  }

  resolveCheckoutConflict(
    runId: string,
    strategy: CheckoutStrategy,
    expectedStateVersion: number
  ): RunState {
    const state = this.requireState(runId, expectedStateVersion)
    if (state.waitingReason !== 'checkout_busy') return state
    if (strategy === 'cancel') return this.cancel(runId, expectedStateVersion)
    if (strategy === 'worktree')
      throw new Error('Create isolated worktree is not available for this Run yet.')
    return state
  }

  onEvent(threadId: string, event: Record<string, unknown>): void {
    const state = this.store.getByThread(threadId)
    if (!state || state.lifecycle === 'terminal') return
    const type = typeof event.type === 'string' ? event.type : ''
    let updated = transition(state, {})
    updated.observedEvidence = evidenceForEvent(updated, event)
    if (type === 'agent_start') {
      updated = {
        ...updated,
        lifecycle: 'active',
        activeTurnId: updated.activeTurnId ?? `turn-${updated.lastEventSequence}`,
      }
    }
    if (type === 'queue_update') updated.hasPendingPiQueue = hasPendingQueue(event)
    if (type === 'tool_execution_start') {
      const id =
        typeof event.toolCallId === 'string'
          ? event.toolCallId
          : `tool-${updated.lastEventSequence}`
      const toolName = typeof event.toolName === 'string' ? event.toolName : 'tool'
      updated.activeTools = {
        ...updated.activeTools,
        [id]: { toolCallId: id, toolName, startedAt: timestamp(), lastUpdateAt: timestamp() },
      }
      updated.lastMeaningfulProgressAt = timestamp()
    }
    if (type === 'tool_execution_end') {
      const id = typeof event.toolCallId === 'string' ? event.toolCallId : ''
      const { [id]: _removed, ...remaining } = updated.activeTools
      updated.activeTools = remaining
      updated.lastMeaningfulProgressAt = timestamp()
      if (
        updated.lifecycle === 'pausing' &&
        updated.pauseAfterCurrentTool &&
        !Object.keys(remaining).length
      ) {
        updated.pauseAfterCurrentTool = false
        this.send(threadId, { type: 'abort' })
      }
      if (isWorkspaceTransportFailure(event)) {
        updated.lifecycle = 'waiting'
        updated.waitingReason = 'connection_lost'
        this.save(updated, checkoutIdentity(updated.workspacePath), 'workspace_transport_failed')
        return
      }
    }
    if (type === 'message_end' && isProviderFailure(event)) {
      this.save(
        {
          ...updated,
          lifecycle: 'terminal',
          phase: null,
          terminalReason: 'failed',
          waitingReason: null,
          activeTools: {},
        },
        checkoutIdentity(updated.workspacePath),
        'provider_failure'
      )
      return
    }
    if (type === 'agent_settled') this.settle({ ...updated, activeTurnId: null })
    else this.save(updated, checkoutIdentity(updated.workspacePath), type || 'event')
  }

  onControl(threadId: string, control: RunControlEvent): void {
    const state = this.store.getByThread(threadId)
    if (
      !state ||
      state.id !== control.context.id ||
      state.contractVersion !== control.context.contractVersion
    )
      return
    if (control.type === 'continuation_ack') {
      this.store.acknowledgeDispatch(control.continuationId)
      this.save(
        transition(state, { recoveryNotice: null }),
        checkoutIdentity(state.workspacePath),
        'continuation_dispatched'
      )
      return
    }
    if (control.type === 'checkpoint') {
      const updated = transition(state, {
        phase: control.payload.phase,
        lastMeaningfulProgressAt: timestamp(),
      })
      this.save(updated, checkoutIdentity(updated.workspacePath), 'checkpoint')
      return
    }
    if (control.type === 'input') {
      const updated = transition(state, {
        lifecycle: 'waiting' as const,
        waitingReason: 'user_input' as const,
        pendingInput: control.payload,
      })
      this.save(updated, checkoutIdentity(updated.workspacePath), 'input_requested')
      return
    }
    const updated = transition(state, {
      outcome: control.payload,
      phase: 'finalizing' as const,
    })
    this.save(updated, checkoutIdentity(updated.workspacePath), 'outcome_reported')
  }

  onWorkerLost(threadId: string, reason: string): void {
    const state = this.store.getByThread(threadId)
    if (!state) return
    const learning = this.store.activeLearningAttempt(state.id)
    if (learning) this.store.finishLearningAttempt(learning, 'failed', reason)
    if (state.lifecycle === 'terminal') return
    this.save(
      transition(state, {
        lifecycle: 'waiting',
        phase: null,
        waitingReason: 'connection_lost',
        activeTools: {},
      }),
      checkoutIdentity(state.workspacePath),
      reason
    )
  }

  private settle(state: RunState): void {
    if (state.lifecycle === 'pausing') {
      this.save(
        { ...state, lifecycle: 'paused', phase: null, activeTools: {}, waitingReason: null },
        checkoutIdentity(state.workspacePath),
        'paused'
      )
      return
    }
    if (state.outcome && Object.keys(state.activeTools).length === 0 && !state.hasPendingPiQueue) {
      const terminal = state.outcome.status === 'completed' ? 'completed' : 'blocked'
      this.save(
        {
          ...state,
          lifecycle: 'terminal',
          terminalReason: terminal,
          reviewState:
            terminal === 'completed' && state.observedEvidence.changedFiles.length > 0
              ? 'ready'
              : 'not_applicable',
          managedTask: state.managedTask
            ? {
                ...state.managedTask,
                state:
                  terminal === 'completed' && state.observedEvidence.changedFiles.length > 0
                    ? 'review_ready'
                    : state.managedTask.state,
              }
            : null,
          updatedAt: timestamp(),
        },
        checkoutIdentity(state.workspacePath),
        'settled'
      )
      this.startNextQueued(checkoutIdentity(state.workspacePath))
      return
    }
    if (
      state.pendingInput ||
      state.pendingApproval ||
      state.hasPendingPiQueue ||
      state.lifecycle === 'paused' ||
      state.lifecycle === 'waiting' ||
      Object.keys(state.activeTools).length > 0
    )
      return
    const fingerprint = progressFingerprint(state)
    const repeatedNoProgressCount =
      fingerprint && fingerprint === state.lastProgressFingerprint
        ? state.repeatedNoProgressCount + 1
        : 0
    if (repeatedNoProgressCount >= 2) {
      this.save(
        {
          ...state,
          lifecycle: 'waiting',
          waitingReason: 'stalled',
          repeatedNoProgressCount,
          lastProgressFingerprint: fingerprint,
        },
        checkoutIdentity(state.workspacePath),
        'no_progress'
      )
      return
    }
    if (state.continuationCountThisCycle >= state.maxContinuationsThisCycle) {
      this.save(
        {
          ...state,
          lifecycle: 'waiting',
          waitingReason: 'continuation_budget_exhausted',
          updatedAt: timestamp(),
        },
        checkoutIdentity(state.workspacePath),
        'budget_exhausted'
      )
      return
    }
    const attempt = state.continuationCountThisCycle + 1
    const continuationId = `${state.id}:${state.runEpoch}:${state.contractVersion}:${attempt}`
    if (!this.store.scheduleDispatch(continuationId, state.id)) return
    const queued = transition(state, {
      ...state,
      lifecycle: 'continuation_queued',
      continuationCountThisCycle: attempt,
      continuationCountTotal: state.continuationCountTotal + 1,
      lastContinuationId: continuationId,
      lastProgressFingerprint: fingerprint,
      repeatedNoProgressCount,
    })
    this.save(queued, checkoutIdentity(queued.workspacePath), 'continuation_scheduled')
    this.send(state.threadId ?? '', {
      type: 'prompt',
      intent: 'run',
      runContext: {
        id: state.id,
        epoch: state.runEpoch,
        contractVersion: state.contractVersion,
        continuationId,
      },
      text: '/openpi-run-continue',
    })
  }

  private sendRunPrompt(state: RunState, text: string, origin?: RemoteTurnContext): void {
    if (!state.threadId) throw new Error('This Run has no active Pi thread.')
    this.send(state.threadId, {
      type: 'prompt',
      intent: 'run',
      runContext: {
        id: state.id,
        epoch: state.runEpoch,
        contractVersion: state.contractVersion,
      },
      ...(origin ? { origin } : {}),
      text,
    })
  }

  private startNextQueued(checkoutId: string): void {
    if (this.store.hasCheckoutOwner(checkoutId)) return
    const queued = this.store.nextQueued(checkoutId)
    if (!queued?.threadId) return
    const active = transition(queued, {
      lifecycle: 'continuation_queued',
      waitingReason: null,
      phase: 'planning',
    })
    this.save(active, checkoutId, 'checkout_acquired')
    this.sendRunPrompt(active, active.contract.originalInput.text)
  }

  private save(state: RunState, checkoutId: string, event: string): void {
    this.store.save(state, checkoutId, event)
    this.publish(state)
  }

  private async refreshManagedReceipt(state: RunState) {
    if (!state.managedTask) return null
    return readGitReceipt(state.managedTask.worktreePath, state.managedTask.baseSha)
  }

  private requireState(runId: string, expectedStateVersion: number): RunState {
    const state = this.store.list().find((item) => item.id === runId)
    if (!state) throw new Error('Run not found.')
    if (state.stateVersion !== expectedStateVersion)
      throw new Error('This Run changed in another window. Refresh and try again.')
    return state
  }
}

export function qualifyLearningContext(state: RunState): LearningContext | null {
  const task = state.managedTask
  const receipt = state.gitReceipt
  const outcome = state.outcome
  if (
    state.executionMode !== 'local' ||
    state.lifecycle !== 'terminal' ||
    state.terminalReason !== 'completed' ||
    state.reviewState !== 'accepted' ||
    !task ||
    !receipt ||
    !outcome ||
    outcome.status !== 'completed' ||
    outcome.contractVersion !== state.contractVersion ||
    state.recoveryNotice !== null ||
    !task.approvedHeadSha ||
    !task.approvedDiffHash ||
    !receipt.headSha ||
    !receipt.diffHash ||
    task.approvedHeadSha !== receipt.headSha ||
    task.approvedDiffHash !== receipt.diffHash ||
    receipt.commitsAhead === 0 ||
    receipt.operation !== 'none' ||
    receipt.dirtyFiles.length > 0 ||
    !outcome.verification?.some(
      (check) =>
        check.result === 'passed' &&
        check.evidenceToolCallId &&
        state.observedEvidence.checks.some(
          (observed) =>
            observed.evidenceToolCallId === check.evidenceToolCallId && observed.result === 'passed'
        )
    ) ||
    outcome.verification.some((check) => check.result === 'failed' || check.result === 'not_run')
  )
    return null
  return {
    runId: state.id,
    contractVersion: state.contractVersion,
    evidenceUris: [`evidence://run/${state.id}/state/${state.stateVersion}`],
    summary: outcome.summary,
    checks: outcome.verification
      .filter((check) => check.result === 'passed')
      .map((check) => ({ label: check.label, result: 'passed' })),
    files: state.observedEvidence.changedFiles.slice(0, 80),
  }
}

function learningAttemptKey(state: RunState): string {
  const receipt = state.gitReceipt
  return createHash('sha256')
    .update(
      [
        state.projectId ??
          projectIdForPath(state.managedTask?.repositoryRoot ?? state.workspacePath),
        state.id,
        String(state.contractVersion),
        receipt?.headSha ?? '',
        receipt?.diffHash ?? '',
      ].join('\n')
    )
    .digest('hex')
}

function hasPendingQueue(event: Record<string, unknown>): boolean {
  const steering = Array.isArray(event.steering) ? event.steering : []
  const followUps = Array.isArray(event.followUp) ? event.followUp : []
  return steering.length > 0 || followUps.length > 0
}

function isWorkspaceTransportFailure(event: Record<string, unknown>): boolean {
  if (event.isError !== true) return false
  const result = event.result
  const text = JSON.stringify(result ?? '').toLowerCase()
  return (
    text.includes('ssh workspace') ||
    text.includes('remote workspace') ||
    text.includes('remote pi connection closed') ||
    text.includes('remote command timed out')
  )
}

function isProviderFailure(event: Record<string, unknown>): boolean {
  const message = event.message
  return (
    Boolean(message) &&
    typeof message === 'object' &&
    (message as { stopReason?: unknown }).stopReason === 'error'
  )
}
