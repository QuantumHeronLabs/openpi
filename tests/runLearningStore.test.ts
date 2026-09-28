import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createRunState } from '../electron/runs/state'
import { RunStore } from '../electron/runs/store'
import { EvidenceResolver } from '../electron/services/evidenceResolver'
import type { SessionIndexStore } from '../electron/session/sessionIndex'
import type { RunState } from '../src/lib/runs'

const directories: string[] = []
const stores: RunStore[] = []

function store(): RunStore {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-run-learning-'))
  directories.push(directory)
  const value = new RunStore(path.join(directory, 'runs.sqlite'))
  stores.push(value)
  return value
}

function acceptedRun(): RunState {
  const state = createRunState({
    threadId: 'thread-accepted',
    sessionPath: null,
    workspacePath: 'C:\\repo',
    text: 'Make an accepted change',
  })
  return {
    ...state,
    projectId: 'project_abc123',
    stateVersion: 7,
    lifecycle: 'terminal',
    terminalReason: 'completed',
    reviewState: 'accepted',
    managedTask: {
      taskId: 'run-accepted',
      sourceThreadId: 'source',
      sourceSessionPath: null,
      repositoryRoot: 'C:\\repo',
      baseBranch: 'main',
      baseSha: 'abcdef1',
      branch: 'agent/run-accepted',
      worktreePath: 'C:\\worktrees\\run-accepted',
      suggestedPort: 25001,
      state: 'approved',
      approvedHeadSha: 'abcdef2',
      approvedDiffHash: 'a'.repeat(64),
      mergedHeadSha: null,
      cleanupError: null,
      environmentWarnings: [],
    },
    gitReceipt: {
      headSha: 'abcdef2',
      diffHash: 'a'.repeat(64),
      dirtyFiles: [],
      stagedFiles: [],
      commitsAhead: 1,
      operation: 'none',
      refreshedAt: '2026-07-28T00:00:00.000Z',
    },
    outcome: {
      status: 'completed',
      contractVersion: state.contractVersion,
      summary: 'Accepted, reviewed change.',
      verification: [{ label: 'Focused tests', result: 'passed', evidenceToolCallId: 'tool-1' }],
    },
    observedEvidence: {
      changedFiles: ['src/example.ts'],
      diffHash: 'a'.repeat(64),
      commands: [],
      checks: [{ name: 'Focused tests', result: 'passed', evidenceToolCallId: 'tool-1' }],
    },
  }
}

afterEach(() => {
  for (const store of stores.splice(0)) store.close()
  for (const directory of directories.splice(0))
    fs.rmSync(directory, { recursive: true, force: true })
})

describe('durable Run-learning acceptance data', () => {
  it('preserves exact accepted evidence and makes failed attempts retryable once', () => {
    const runs = store()
    const run = acceptedRun()
    runs.save(run, 'checkout', 'review_accepted')

    expect(runs.findEvent(run.id, 7)?.state.outcome?.summary).toBe('Accepted, reviewed change.')
    const resolver = new EvidenceResolver(
      { getSavedInsight: () => null } as unknown as SessionIndexStore,
      () => runs
    )
    expect(resolver.resolve('C:\\repo', `evidence://run/${run.id}/state/7`)).toMatchObject({
      availability: 'available',
      files: ['src/example.ts'],
      checks: [{ label: 'Focused tests', result: 'passed' }],
    })

    const input = {
      key: 'attempt',
      runId: run.id,
      receiptHash: 'a'.repeat(64),
      contractVersion: 1,
    }
    expect(runs.beginLearningAttempt(input)).toBeNull()
    expect(runs.beginLearningAttempt(input)).toBe('active')
    runs.finishLearningAttempt('attempt', 'failed', 'Rejected evidence')
    expect(runs.beginLearningAttempt(input)).toBeNull()
    runs.finishLearningAttempt('attempt', 'submitted', 'Persisted')
    expect(runs.beginLearningAttempt(input)).toBe('submitted')

    runs.releaseRestartedRuns()
    expect(runs.list()[0]).toMatchObject({ lifecycle: 'terminal', reviewState: 'accepted' })
  })
})
