import { ipcRenderer } from 'electron'
import { IPC } from '../../src/lib/ipc'
import type {
  EvidenceResolution,
  MemoryStatus,
  ProjectLearningSnapshot,
  ProjectMemory,
} from '../../src/lib/projectLearning'

export const projectLearningApi = {
  learning: {
    list: (workspacePath: string): Promise<ProjectLearningSnapshot> =>
      ipcRenderer.invoke(IPC.LEARNING_LIST, { workspacePath }),
    defaults: (
      workspacePath: string,
      insightId: string
    ): Promise<{ kind: ProjectMemory['kind']; title: string; body: string; tags: string[] }> =>
      ipcRenderer.invoke(IPC.LEARNING_DEFAULTS, { workspacePath, insightId }),
    promote: (payload: {
      workspacePath: string
      insightId: string
      kind: ProjectMemory['kind']
      title: string
      body: string
      tags: string[]
    }): Promise<ProjectMemory> => ipcRenderer.invoke(IPC.LEARNING_PROMOTE, payload),
    update: (
      workspacePath: string,
      payload: {
        id: string
        expectedRevision: number
        kind?: ProjectMemory['kind']
        title?: string
        body?: string
        tags?: string[]
        confidence?: ProjectMemory['confidence']
      }
    ): Promise<ProjectMemory> =>
      ipcRenderer.invoke(IPC.LEARNING_UPDATE, { workspacePath, payload }),
    setStatus: (
      workspacePath: string,
      status: MemoryStatus,
      payload: { id: string; expectedRevision: number; rejectionReason?: string }
    ): Promise<ProjectMemory> =>
      ipcRenderer.invoke(IPC.LEARNING_STATUS, { workspacePath, status, payload }),
    openEvidence: (workspacePath: string, evidenceUri: string): Promise<EvidenceResolution> =>
      ipcRenderer.invoke(IPC.LEARNING_EVIDENCE_OPEN, { workspacePath, evidenceUri }),
    onChanged: (callback: (workspacePath: string) => void): (() => void) => {
      const handler = (_event: Electron.IpcRendererEvent, value: unknown) => {
        if (
          value &&
          typeof value === 'object' &&
          'workspacePath' in value &&
          typeof value.workspacePath === 'string'
        )
          callback(value.workspacePath)
      }
      ipcRenderer.on(IPC.LEARNING_CHANGED, handler)
      return () => ipcRenderer.removeListener(IPC.LEARNING_CHANGED, handler)
    },
  },
} as const
