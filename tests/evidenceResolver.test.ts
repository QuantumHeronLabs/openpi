import { describe, expect, it } from 'vitest'
import { createRunState } from '../electron/runs/state'
import type { RunStore } from '../electron/runs/store'
import { EvidenceResolver } from '../electron/services/evidenceResolver'
import type { SessionIndexStore } from '../electron/session/sessionIndex'

const workspace = 'C:\\repo'
const signalId = '11111111-1111-4111-8111-111111111111'

describe('EvidenceResolver', () => {
  it('resolves a saved Signal from its durable notebook record', () => {
    const sessions = {
      getSavedInsight: (id: string) =>
        id === signalId
          ? {
              id,
              workspacePath: workspace,
              sessionPath: null,
              toolCallId: 'tool-signal',
              createdAt: '2026-01-01T00:00:00.000Z',
              category: 'learning' as const,
              title: 'Persisted signal',
              explanation: 'This evidence comes from the saved notebook record.',
              evidence: [{ type: 'file' as const, path: 'src/example.ts' }],
              confidence: 'high' as const,
              basis: 'observed' as const,
              knowledgeCandidate: true,
            }
          : null,
    } as unknown as SessionIndexStore
    const resolver = new EvidenceResolver(sessions, () => null)

    expect(resolver.resolve(workspace, `evidence://signal/${signalId}/entry`)).toMatchObject({
      kind: 'signal',
      availability: 'available',
      toolCallId: 'tool-signal',
      evidence: [{ path: 'src/example.ts' }],
    })
  })

  it('returns explicit unavailable evidence when an immutable Run event is absent', () => {
    const resolver = new EvidenceResolver(
      { getSavedInsight: () => null } as unknown as SessionIndexStore,
      () => ({ findEvent: () => null }) as unknown as RunStore
    )

    expect(resolver.resolve(workspace, `evidence://run/${signalId}/state/4`)).toMatchObject({
      kind: 'run',
      availability: 'unavailable',
      reason: expect.stringContaining('immutable Run event'),
    })
  })

  it('returns only reviewed Run receipt, checks, and files', () => {
    const state = createRunState({
      threadId: 'thread-evidence',
      sessionPath: null,
      workspacePath: workspace,
    })
    const reviewed = {
      ...state,
      managedTask: { ...state.managedTask, repositoryRoot: workspace, approvedHeadSha: 'head' },
      gitReceipt: {
        headSha: 'head',
        diffHash: 'diff',
        dirtyFiles: [],
        stagedFiles: [],
        commitsAhead: 1,
        operation: 'none',
        refreshedAt: '2026-01-01T00:00:00.000Z',
      },
      observedEvidence: { ...state.observedEvidence, changedFiles: ['src/example.ts'] },
      outcome: {
        status: 'completed' as const,
        contractVersion: state.contractVersion,
        summary: 'Reviewed change',
        verification: [
          { label: 'Tests', result: 'passed' as const, evidenceToolCallId: 'tool-check' },
        ],
      },
    }
    const resolver = new EvidenceResolver(
      { getSavedInsight: () => null } as unknown as SessionIndexStore,
      () =>
        ({
          findEvent: () => ({
            sequence: 4,
            type: 'accepted',
            createdAt: '2026-01-01T00:00:00.000Z',
            state: reviewed,
          }),
        }) as unknown as RunStore
    )

    expect(
      resolver.resolve(workspace, `evidence://run/${signalId}/state/${reviewed.stateVersion}`)
    ).toMatchObject({
      availability: 'available',
      receipt: { headSha: 'head', diffHash: 'diff' },
      checks: [{ label: 'Tests', result: 'passed' }],
      files: ['src/example.ts'],
    })
  })
})
