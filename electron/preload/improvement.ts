import { ipcRenderer } from 'electron'
import type {
  CodexReadiness,
  ImprovementDiscovery,
  ImprovementEvidenceResolution,
  ImprovementFinding,
  ImprovementFindingStatus,
  ImprovementHandoff,
  ImprovementSettings,
  ImprovementSnapshot,
  ResearchSnapshot,
} from '../../src/lib/improvement'
import { IPC } from '../../src/lib/ipc'

export const improvementApi = {
  improvement: {
    snapshot: (): Promise<ImprovementSnapshot> => ipcRenderer.invoke(IPC.IMPROVEMENT_SNAPSHOT),
    openControlRoom: (): Promise<void> => ipcRenderer.invoke(IPC.IMPROVEMENT_OPEN_CONTROL),
    updateSettings: (payload: {
      projectPath: string
      expectedRevision?: number
      allowProviderExcerpts?: boolean
      targetEligible?: boolean
      analysisBudgetPerDay?: number
    }): Promise<ImprovementSettings> => ipcRenderer.invoke(IPC.IMPROVEMENT_SETTINGS, payload),
    createFinding: (payload: {
      projectPath: string
      title: string
      claim: string
      reproduction: string
      targetMetric: string
      risk: ImprovementFinding['risk']
      confidence: ImprovementFinding['confidence']
      evidenceUris: string[]
    }): Promise<ImprovementFinding> => ipcRenderer.invoke(IPC.IMPROVEMENT_CREATE_FINDING, payload),
    captureSignal: (insightId: string): Promise<ImprovementFinding> =>
      ipcRenderer.invoke(IPC.IMPROVEMENT_CAPTURE_SIGNAL, { insightId }),
    queueDiscovery: (
      projectPath: string,
      source: 'manual' | 'run' | 'diagnostic' = 'manual',
      evidenceUris: string[] = []
    ): Promise<ImprovementDiscovery> =>
      ipcRenderer.invoke(IPC.IMPROVEMENT_QUEUE_DISCOVERY, {
        projectPath,
        source,
        evidenceUris,
      }),
    setDiscoveryStatus: (
      id: string,
      expectedRevision: number,
      status: 'reviewed' | 'dismissed'
    ): Promise<ImprovementDiscovery> =>
      ipcRenderer.invoke(IPC.IMPROVEMENT_DISCOVERY_STATUS, {
        id,
        expectedRevision,
        status,
      }),
    importResearch: (payload: {
      projectPath: string
      url: string
      title: string
      excerpt: string
    }): Promise<ResearchSnapshot> => ipcRenderer.invoke(IPC.IMPROVEMENT_IMPORT_RESEARCH, payload),
    setFindingStatus: (
      id: string,
      expectedRevision: number,
      status: ImprovementFindingStatus,
      rejectionReason?: string
    ): Promise<ImprovementFinding> =>
      ipcRenderer.invoke(IPC.IMPROVEMENT_FINDING_STATUS, {
        id,
        expectedRevision,
        status,
        rejectionReason,
      }),
    searchEvidence: (query: string, projectPath?: string) =>
      ipcRenderer.invoke(IPC.IMPROVEMENT_SEARCH_EVIDENCE, { query, projectPath }),
    openEvidence: (uri: string): Promise<ImprovementEvidenceResolution> =>
      ipcRenderer.invoke(IPC.IMPROVEMENT_OPEN_EVIDENCE, { uri }),
    codexReadiness: (): Promise<CodexReadiness> =>
      ipcRenderer.invoke(IPC.IMPROVEMENT_CODEX_READINESS),
    prepareCycle: (
      findingId: string,
      expectedFindingRevision: number,
      executor: 'pi' | 'codex_cli' | 'external'
    ): Promise<ImprovementHandoff> =>
      ipcRenderer.invoke(IPC.IMPROVEMENT_PREPARE_CYCLE, {
        findingId,
        expectedFindingRevision,
        executor,
      }),
    exportHandoff: (cycleId: string): Promise<{ fileName: string; manifestHash: string } | null> =>
      ipcRenderer.invoke(IPC.IMPROVEMENT_EXPORT_HANDOFF, { cycleId }),
    onChanged: (callback: () => void): (() => void) => {
      const handler = () => callback()
      ipcRenderer.on(IPC.IMPROVEMENT_CHANGED, handler)
      return () => ipcRenderer.removeListener(IPC.IMPROVEMENT_CHANGED, handler)
    },
  },
} as const
