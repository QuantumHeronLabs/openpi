import { describe, expect, it, vi } from 'vitest'
import { handleImprovementControlRequest } from '../electron/services/improvementControl'
import type { ImprovementService } from '../electron/services/improvementService'

function service(overrides: Record<string, unknown> = {}): ImprovementService {
  return {
    snapshot: vi.fn(() => ({
      controlSessionPath: null,
      findings: [],
      cycles: [],
      settings: [
        {
          projectId: 'project_abc123',
          projectPath: 'C:\repo',
          indexLocally: true,
          allowProviderExcerpts: true,
          targetEligible: true,
          automationUnlocked: false,
          cleanShadowCycles: 0,
          analysisBudgetPerDay: 6,
          revision: 1,
          updatedAt: new Date().toISOString(),
        },
      ],
      pendingCount: 1,
      activeCount: 0,
    })),
    searchEvidence: vi.fn(() => [
      {
        id: '00000000-0000-4000-8000-000000000001',
        uri: 'evidence://signal/signal-1/entry',
        projectId: 'project_abc123',
        kind: 'signal',
        title: 'Archive signal',
        excerpt: 'Archive evidence',
        contentHash: 'a'.repeat(64),
        createdAt: new Date().toISOString(),
      },
    ]),
    openEvidence: vi.fn(() => ({
      status: 'available',
      evidence: {
        id: '00000000-0000-4000-8000-000000000001',
        uri: 'evidence://signal/signal-1/entry',
        projectId: 'project_abc123',
        kind: 'signal',
        title: 'Archive signal',
        excerpt: 'Archive evidence',
        contentHash: 'a'.repeat(64),
        createdAt: new Date().toISOString(),
      },
    })),
    createFinding: vi.fn(() => ({ id: '00000000-0000-4000-8000-000000000002' })),
    ...overrides,
  } as unknown as ImprovementService
}

describe('improvement control tools', () => {
  it('returns only evidence scoped to an opted-in project', () => {
    const value = handleImprovementControlRequest(service(), {
      action: 'search',
      projectPath: 'C:\repo',
      query: 'archive',
    })
    expect(value).toContain('evidence://signal/signal-1/entry')
  })

  it('rejects a provider evidence request when the project has not opted in', () => {
    const controlled = service({
      snapshot: vi.fn(() => ({
        controlSessionPath: null,
        findings: [],
        cycles: [],
        settings: [],
        pendingCount: 0,
        activeCount: 0,
      })),
    })
    expect(() =>
      handleImprovementControlRequest(controlled, {
        action: 'search',
        projectPath: 'C:\repo',
        query: 'archive',
      })
    ).toThrow(/not enabled/i)
  })
})
