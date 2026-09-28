import { describe, expect, it } from 'vitest'
import { qualifyLearningContext, RunManager } from '../electron/runs/manager'
import { createRunState } from '../electron/runs/state'
import type { RunStore } from '../electron/runs/store'
import type { RunState } from '../src/lib/runs'

function eligibleRun(): RunState {
  const state = createRunState({
    threadId: 'thread-learning',
    sessionPath: null,
    workspacePath: 'C:\\repo',
    text: 'Make a verified change',
  })
  return {
    ...state,
    executionMode: 'local',
    lifecycle: 'terminal',
    terminalReason: 'completed',
    reviewState: 'accepted',
    recoveryNotice: null,
    managedTask: {
      taskId: 'run-abcdef',
      sourceThreadId: 'source-thread',
      sourceSessionPath: null,
      repositoryRoot: 'C:\\repo',
      baseBranch: 'main',
      baseSha: '1111111',
      branch: 'agent/run-abcdef',
      worktreePath: 'C:\\worktrees\\run-abcdef',
      suggestedPort: 24567,
      state: 'approved',
      approvedHeadSha: '2222222',
      approvedDiffHash: 'a'.repeat(64),
      mergedHeadSha: null,
      cleanupError: null,
      environmentWarnings: [],
    },
    gitReceipt: {
      headSha: '2222222',
      diffHash: 'a'.repeat(64),
      dirtyFiles: [],
      stagedFiles: [],
      commitsAhead: 1,
      operation: 'none',
      refreshedAt: new Date().toISOString(),
    },
    outcome: {
      status: 'completed',
      contractVersion: state.contractVersion,
      summary: 'Implemented and verified a durable project convention.',
      verification: [
        { label: 'Focused tests', result: 'passed', evidenceToolCallId: 'tool-check-1' },
      ],
    },
    observedEvidence: {
      changedFiles: ['src/example.ts'],
      diffHash: 'a'.repeat(64),
      commands: [],
      checks: [{ name: 'Focused tests', result: 'passed', evidenceToolCallId: 'tool-check-1' }],
    },
  }
}

describe('Run learning qualification', () => {
  it('accepts only verification linked to an observed successful check', () => {
    const state = eligibleRun()
    expect(qualifyLearningContext(state)).not.toBeNull()

    const unobserved = {
      ...state,
      observedEvidence: { ...state.observedEvidence, checks: [] },
    }
    expect(qualifyLearningContext(unobserved)).toBeNull()
  })

  it('rejects recovered, stale-contract, and failed-verification Runs', () => {
    const state = eligibleRun()
    expect(qualifyLearningContext({ ...state, recoveryNotice: 'Worker was recovered.' })).toBeNull()
    expect(
      qualifyLearningContext({
        ...state,
        outcome: state.outcome ? { ...state.outcome, contractVersion: 99 } : null,
      })
    ).toBeNull()
    expect(
      qualifyLearningContext({
        ...state,
        outcome: state.outcome
          ? {
              ...state.outcome,
              verification: [
                ...(state.outcome.verification ?? []),
                { label: 'Build', result: 'failed' },
              ],
            }
          : null,
      })
    ).toBeNull()
  })

  it('does not queue a duplicate visible learning turn while an attempt is active', () => {
    const state = eligibleRun()
    let active = false
    const store = {
      list: () => [state],
      beginLearningAttempt: () => {
        if (active) return 'active' as const
        active = true
        return null
      },
    } as unknown as RunStore
    const sent: unknown[] = []
    const manager = new RunManager(
      store,
      (_threadId, command) => sent.push(command),
      () => {}
    )

    manager.generateLearnings(state.id, state.stateVersion)
    expect(() => manager.generateLearnings(state.id, state.stateVersion)).toThrow(
      'already in progress'
    )
    expect(sent).toHaveLength(2)
  })
})
