import fs from 'node:fs'
import { type BrowserWindow, dialog, type IpcMain } from 'electron'
import { z } from 'zod'
import {
  improvementCycleStartSchema,
  improvementDiscoveryActionSchema,
  improvementDiscoveryQueueSchema,
  improvementEvidenceSearchSchema,
  improvementFindingActionSchema,
  improvementFindingCreateSchema,
  improvementHandoffExportSchema,
  improvementSettingsUpdateSchema,
  improvementSignalCaptureSchema,
  researchSnapshotImportSchema,
} from '../../src/lib/improvement'
import { IPC } from '../../src/lib/ipc'
import type { ImprovementService } from '../services/improvementService'

interface ImprovementIpcDeps {
  ipcMain: IpcMain
  getService: () => ImprovementService | null
  getMainWindow: () => BrowserWindow | null
}

function service(deps: ImprovementIpcDeps): ImprovementService {
  const value = deps.getService()
  if (!value) throw new Error('Self-improvement is not ready.')
  return value
}

export function registerImprovementIpc(deps: ImprovementIpcDeps): void {
  deps.ipcMain.handle(IPC.IMPROVEMENT_SNAPSHOT, () => service(deps).snapshot())
  deps.ipcMain.handle(IPC.IMPROVEMENT_OPEN_CONTROL, () => service(deps).openControlRoom())
  deps.ipcMain.handle(IPC.IMPROVEMENT_SETTINGS, (_event, raw: unknown) => {
    const request = improvementSettingsUpdateSchema.parse(raw)
    const { projectPath, expectedRevision, ...patch } = request
    return service(deps).updateSettings(projectPath, expectedRevision, patch)
  })
  deps.ipcMain.handle(IPC.IMPROVEMENT_CREATE_FINDING, (_event, raw: unknown) =>
    service(deps).createFinding(improvementFindingCreateSchema.parse(raw))
  )
  deps.ipcMain.handle(IPC.IMPROVEMENT_CAPTURE_SIGNAL, (_event, raw: unknown) =>
    service(deps).captureSignal(improvementSignalCaptureSchema.parse(raw).insightId)
  )
  deps.ipcMain.handle(IPC.IMPROVEMENT_QUEUE_DISCOVERY, (_event, raw: unknown) => {
    const request = improvementDiscoveryQueueSchema.parse(raw)
    return service(deps).queueDiscovery(request.projectPath, request.source, request.evidenceUris)
  })
  deps.ipcMain.handle(IPC.IMPROVEMENT_DISCOVERY_STATUS, (_event, raw: unknown) => {
    const request = improvementDiscoveryActionSchema.parse(raw)
    return service(deps).setDiscoveryStatus(request.id, request.expectedRevision, request.status)
  })
  deps.ipcMain.handle(IPC.IMPROVEMENT_IMPORT_RESEARCH, (_event, raw: unknown) => {
    const request = researchSnapshotImportSchema.parse(raw)
    return service(deps).importResearch(request.projectPath, {
      url: request.url,
      title: request.title,
      excerpt: request.excerpt,
    })
  })
  deps.ipcMain.handle(IPC.IMPROVEMENT_FINDING_STATUS, (_event, raw: unknown) => {
    const request = improvementFindingActionSchema.parse(raw)
    return service(deps).setFindingStatus(
      request.id,
      request.expectedRevision,
      request.status,
      request.rejectionReason
    )
  })
  deps.ipcMain.handle(IPC.IMPROVEMENT_SEARCH_EVIDENCE, (_event, raw: unknown) => {
    const request = improvementEvidenceSearchSchema.parse(raw)
    return service(deps).searchEvidence(request.query, request.projectPath)
  })
  deps.ipcMain.handle(IPC.IMPROVEMENT_OPEN_EVIDENCE, (_event, raw: unknown) => {
    const uri = z
      .object({
        uri: z
          .string()
          .regex(/^evidence:\/\//)
          .max(512),
      })
      .parse(raw).uri
    return service(deps).openEvidence(uri)
  })
  deps.ipcMain.handle(IPC.IMPROVEMENT_CODEX_READINESS, () => service(deps).codexReadiness())
  deps.ipcMain.handle(IPC.IMPROVEMENT_PREPARE_CYCLE, async (_event, raw: unknown) => {
    const request = improvementCycleStartSchema.parse(raw)
    return service(deps).prepareCycle(
      request.findingId,
      request.expectedFindingRevision,
      request.executor
    )
  })
  deps.ipcMain.handle(IPC.IMPROVEMENT_EXPORT_HANDOFF, async (_event, raw: unknown) => {
    const { cycleId } = improvementHandoffExportSchema.parse(raw)
    const handoff = service(deps).handoffForCycle(cycleId)
    const options = {
      title: 'Export Codex evidence bundle',
      defaultPath: `openpi-improvement-${cycleId.slice(0, 8)}.json`,
      filters: [{ name: 'JSON', extensions: ['json'] }],
    }
    const parent = deps.getMainWindow()
    const result = parent
      ? await dialog.showSaveDialog(parent, options)
      : await dialog.showSaveDialog(options)
    if (result.canceled || !result.filePath) return null
    fs.writeFileSync(result.filePath, `${JSON.stringify(handoff, null, 2)}\n`, 'utf8')
    return {
      fileName: result.filePath.split(/[\\/]/).at(-1) ?? result.filePath,
      manifestHash: handoff.manifestHash,
    }
  })
  service(deps).subscribe(() => deps.getMainWindow()?.webContents.send(IPC.IMPROVEMENT_CHANGED))
}
