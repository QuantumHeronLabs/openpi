import type { IpcMain } from 'electron'
import { IPC } from '../../src/lib/ipc'
import {
  runAnswerInputSchema,
  runCheckoutConflictSchema,
  runIdSchema,
  runListSchema,
  runManagedActionSchema,
  runPauseSchema,
  runRequestChangesSchema,
} from '../../src/lib/runs'
import type { RunManager } from './manager'

interface RunsIpcDeps {
  ipcMain: IpcMain
  getRunManager: () => RunManager | null
}

function requireManager(getRunManager: () => RunManager | null): RunManager {
  const manager = getRunManager()
  if (!manager) throw new Error('Run orchestration is not ready.')
  return manager
}

export function registerRunsIpc(deps: RunsIpcDeps): void {
  deps.ipcMain.handle(IPC.RUN_LIST, (_event, raw: unknown) => {
    const request = runListSchema.parse(raw)
    return requireManager(deps.getRunManager).list(request?.workspacePath)
  })
  deps.ipcMain.handle(IPC.RUN_GET, (_event, raw: unknown) => {
    const { runId } = runIdSchema.parse(raw)
    return (
      requireManager(deps.getRunManager)
        .list()
        .find((state) => state.id === runId) ?? null
    )
  })
  deps.ipcMain.handle(IPC.RUN_PAUSE, (_event, raw: unknown) => {
    const request = runPauseSchema.parse(raw)
    return requireManager(deps.getRunManager).pause(
      request.runId,
      request.mode,
      request.expectedStateVersion
    )
  })
  deps.ipcMain.handle(IPC.RUN_RESUME, (_event, raw: unknown) => {
    const request = runIdSchema.parse(raw)
    return requireManager(deps.getRunManager).resume(request.runId, request.expectedStateVersion)
  })
  deps.ipcMain.handle(IPC.RUN_CANCEL, (_event, raw: unknown) => {
    const request = runIdSchema.parse(raw)
    return requireManager(deps.getRunManager).cancel(request.runId, request.expectedStateVersion)
  })
  deps.ipcMain.handle(IPC.RUN_ANSWER_INPUT, (_event, raw: unknown) => {
    const request = runAnswerInputSchema.parse(raw)
    return requireManager(deps.getRunManager).answerInput(
      request.runId,
      request.answer,
      request.expectedStateVersion
    )
  })
  deps.ipcMain.handle(IPC.RUN_ACCEPT_REVIEW, async (_event, raw: unknown) => {
    const request = runIdSchema.parse(raw)
    return await requireManager(deps.getRunManager).acceptReview(
      request.runId,
      request.expectedStateVersion
    )
  })
  deps.ipcMain.handle(IPC.RUN_REFRESH_RECEIPT, async (_event, raw: unknown) => {
    const request = runManagedActionSchema.parse(raw)
    return await requireManager(deps.getRunManager).refreshReceipt(
      request.runId,
      request.expectedStateVersion
    )
  })
  deps.ipcMain.handle(IPC.RUN_MERGE, async (_event, raw: unknown) => {
    const request = runManagedActionSchema.parse(raw)
    return await requireManager(deps.getRunManager).merge(
      request.runId,
      request.expectedStateVersion
    )
  })
  deps.ipcMain.handle(IPC.RUN_ABANDON, (_event, raw: unknown) => {
    const request = runManagedActionSchema.parse(raw)
    return requireManager(deps.getRunManager).abandon(request.runId, request.expectedStateVersion)
  })
  deps.ipcMain.handle(IPC.RUN_CLEANUP, async (_event, raw: unknown) => {
    const request = runManagedActionSchema.parse(raw)
    return await requireManager(deps.getRunManager).cleanup(
      request.runId,
      request.expectedStateVersion
    )
  })
  deps.ipcMain.handle(IPC.RUN_REQUEST_CHANGES, (_event, raw: unknown) => {
    const request = runRequestChangesSchema.parse(raw)
    return requireManager(deps.getRunManager).requestChanges(
      request.runId,
      request.text,
      request.expectedStateVersion
    )
  })
  deps.ipcMain.handle(IPC.RUN_RESOLVE_CHECKOUT_CONFLICT, (_event, raw: unknown) => {
    const request = runCheckoutConflictSchema.parse(raw)
    return requireManager(deps.getRunManager).resolveCheckoutConflict(
      request.runId,
      request.strategy,
      request.expectedStateVersion
    )
  })
  deps.ipcMain.handle(IPC.RUN_GENERATE_LEARNINGS, (_event, raw: unknown) => {
    const request = runIdSchema.parse(raw)
    return requireManager(deps.getRunManager).generateLearnings(
      request.runId,
      request.expectedStateVersion
    )
  })
  deps.ipcMain.handle(IPC.RUN_COMMIT, async (_event, raw: unknown) => {
    const request = runManagedActionSchema.parse(raw)
    return await requireManager(deps.getRunManager).commitManaged(
      request.runId,
      request.expectedStateVersion
    )
  })
}
