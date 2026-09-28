import type { BrowserWindow, IpcMain } from 'electron'
import { z } from 'zod'
import { IPC } from '../../src/lib/ipc'
import {
  evidenceOpenRequestSchema,
  learningListRequestSchema,
  memoryActionRequestSchema,
  memoryStatusSchema,
  memoryUpdateRequestSchema,
  promoteInsightRequestSchema,
} from '../../src/lib/projectLearning'
import type { ProjectLearningService } from '../services/projectLearningService'

interface ProjectLearningIpcDeps {
  ipcMain: IpcMain
  getService: () => ProjectLearningService | null
  getMainWindow: () => BrowserWindow | null
}

function service(deps: ProjectLearningIpcDeps): ProjectLearningService {
  const value = deps.getService()
  if (!value) throw new Error('Project learning is not ready.')
  return value
}

export function registerProjectLearningIpc(deps: ProjectLearningIpcDeps): void {
  deps.ipcMain.handle(IPC.LEARNING_LIST, (_event, raw: unknown) =>
    service(deps).snapshot(learningListRequestSchema.parse(raw).workspacePath)
  )
  deps.ipcMain.handle(IPC.LEARNING_DEFAULTS, (_event, raw: unknown) => {
    const request = z
      .object({ workspacePath: z.string().min(1), insightId: z.string().uuid() })
      .parse(raw)
    return service(deps).defaultsForSignal(request.workspacePath, request.insightId)
  })
  deps.ipcMain.handle(IPC.LEARNING_PROMOTE, (_event, raw: unknown) => {
    const request = promoteInsightRequestSchema.parse(raw)
    return service(deps).promoteSignal(request)
  })
  deps.ipcMain.handle(IPC.LEARNING_UPDATE, (_event, raw: unknown) => {
    const request = z
      .object({ workspacePath: z.string().min(1), payload: memoryUpdateRequestSchema })
      .parse(raw)
    const { id, expectedRevision, ...patch } = request.payload
    return service(deps).updateMemory(request.workspacePath, id, expectedRevision, patch)
  })
  deps.ipcMain.handle(IPC.LEARNING_STATUS, (_event, raw: unknown) => {
    const request = z
      .object({
        workspacePath: z.string().min(1),
        status: memoryStatusSchema,
        payload: memoryActionRequestSchema,
      })
      .parse(raw)
    return service(deps).setMemoryStatus(
      request.workspacePath,
      request.payload.id,
      request.payload.expectedRevision,
      request.status,
      request.payload.rejectionReason
    )
  })
  deps.ipcMain.handle(IPC.LEARNING_EVIDENCE_OPEN, (_event, raw: unknown) => {
    const request = evidenceOpenRequestSchema.parse(raw)
    return service(deps).resolveEvidence(request.workspacePath, request.evidenceUri)
  })
  service(deps).subscribe((workspacePath) =>
    deps.getMainWindow()?.webContents.send(IPC.LEARNING_CHANGED, { workspacePath })
  )
}
