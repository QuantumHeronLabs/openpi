import type { BrowserWindow, IpcMain } from 'electron'
import type { OutputLine } from '../../src/lib/ipc'
import type * as GitHost from '../git/gitHost'
import { registerGitIpc } from '../git/ipc'
import type { MobileAccessApi } from '../mobile/access'
import { registerExtensionUiHandlers } from '../pi/extensionUiHost'
import { registerProviderHandlers } from '../pi/providerHost'
import type { SidecarCommand, SidecarMessage } from '../pi/sidecar'
import { checkPiUpdate, installPiUpdate } from '../pi/updater'
import type { RemoteConnectionManager } from '../remote/connectionManager'
import { registerRunsIpc } from '../runs/ipc'
import type { RunManager } from '../runs/manager'
import type { CompanionProjector } from '../services/companionProjector'
import type { CompanionWindows } from '../services/companionWindows'
import type * as CustomizationsHost from '../services/customizations'
import type * as FffHost from '../services/fffHost'
import type { ImprovementService } from '../services/improvementService'
import { emitSessionError, playSoundEffectId } from '../services/notificationHost'
import type { PetPackStore } from '../services/petPacks'
import type { ProjectLearningService } from '../services/projectLearningService'
import { filterBlockedPaths } from '../services/protectedPaths'
import type { PtyHost } from '../services/ptyHost'
import type { RemotePtyHost } from '../services/remotePtyHost'
import { getSettings, saveSettings as writeSettings } from '../services/settingsHost'
import { getAgentDir, getAppInfo } from '../services/shellEnv'
import {
  checkForAppUpdate,
  openReleasePage,
  quitAndInstall,
  readChangelog,
} from '../services/updater'
import {
  buildWorkbenchContextPrefix,
  getWorkbenchContext,
  updateTerminalOutput,
  updateVisibleFile,
} from '../services/workbenchContext'
import { registerSessionArchiveIpc } from '../session/archiveIpc'
import { registerSessionsIpc } from '../session/ipc'
import {
  activeWorkspacePath,
  applySessionValues,
  createRequestId,
  ensureActiveSession,
  ensurePiSidecarStarted,
  getDeferredWorkspace,
  getPiSidecarHost,
  getSessionState,
  getWorkerDiagnostics,
  normalizeSessionReady,
  refreshSessionIndex,
  requirePiSidecar,
  startSession,
} from '../session/sessionHost'
import type { SessionIndexStore } from '../session/sessionIndex'
import { threadCwdRegistry } from '../session/threadCwd'
import { registerAgentReviewIpc } from './agentReview'
import { registerCompanionIpc } from './companion'
import { registerCustomizationsIpc } from './customizations'
import { registerDiagnosticsIpc } from './diagnostics'
import { registerFileIpc } from './files'
import { registerImprovementIpc } from './improvement'
import { registerInsightsIpc } from './insights'
import { registerLauncherIpc } from './launcher'
import { registerMobileAccessIpc } from './mobile'
import { registerMobileApprovalIpc } from './mobileApproval'
import { registerPreferencesIpc } from './preferences'
import { registerProjectLearningIpc } from './projectLearning'
import { registerPtyIpc } from './pty'
import { registerRemoteIpc } from './remote'
import { registerResourcesIpc } from './resources'
import { registerSearchIpc } from './search'
import { registerSettingsIpc } from './settings'
import { registerSoundIpc } from './sound'
import { registerThemeIpc } from './themes'
import { registerUpdateIpc } from './update'
import { registerWorkbenchIpc } from './workbench'
import { registerWorkspacesIpc } from './workspaces'

type PtyHostInstance = InstanceType<typeof PtyHost>

interface RegisterMainIpcHandlersDeps {
  ipcMain: IpcMain
  getMainWindow: () => BrowserWindow | null
  outputBuffer: OutputLine[]
  getSessionIndex: () => SessionIndexStore | null
  getRemoteConnections: () => RemoteConnectionManager | null
  getCustomizationsHost: () => Promise<typeof CustomizationsHost>
  getFffHost: () => Promise<typeof FffHost>
  ensureFffInitialized: (cwd: string) => Promise<typeof FffHost | null>
  getGitHost: () => Promise<typeof GitHost>
  restartGitMonitoring: (cwd: string) => Promise<void>
  hasPtyHost: () => boolean
  getPtyHost: () => Promise<PtyHostInstance>
  getRemotePtyHost: () => RemotePtyHost | null
  confirmHighRiskMutation: (options: {
    title: string
    message: string
    detail: string
  }) => Promise<boolean>
  emitOutputLine: (line: OutputLine) => void
  createRequestId: () => string
  requestSidecar: <T extends SidecarMessage>(
    message: SidecarCommand & { requestId: string }
  ) => Promise<T>
  sendSidecar: (message: SidecarCommand) => void
  getRunManager?: () => RunManager | null
  getCompanionProjector?: () => CompanionProjector | null
  showSiege?: () => void
  getCompanionWindows?: () => CompanionWindows | null
  activateCompanionProject?: (projectPath: string) => void
  openCompanionEvidence?: (projectPath: string, evidenceUri: string) => void
  onCompanionProfileUpdated?: (
    profile: import('../../src/lib/companion').ProjectHarnessProfile
  ) => void
  getPetPacks?: () => PetPackStore | null
  getProjectLearningService?: () => ProjectLearningService | null
  getImprovementService?: () => ImprovementService | null
  getMobileAccess?: () => MobileAccessApi | null
  getMobileApprovals?: () => import('../mobile/approval').MobileApprovalQueue | null
}

async function getCommitAgentContext(
  sessionIndex: SessionIndexStore | null
): Promise<string | undefined> {
  const sessionFile = getSessionState()?.sessionFile
  if (!sessionFile || !sessionIndex) return undefined
  try {
    const page = await sessionIndex.getSessionMessages(sessionFile, { limit: 10 })
    for (let index = page.messages.length - 1; index >= 0; index--) {
      const message = page.messages[index]
      if (message?.role === 'assistant' && message.text) return message.text
    }
  } catch {
    // non-fatal — session messages may not be available
  }
  return undefined
}

export function registerMainIpcHandlers(deps: RegisterMainIpcHandlersDeps): void {
  registerExtensionUiHandlers(deps.ipcMain)
  registerProviderHandlers({
    getSessionIndex: deps.getSessionIndex,
    isSelfImprovementSession: () =>
      deps.getImprovementService?.()?.isControlSession(getSessionState()?.sessionFile ?? null) ??
      false,
  })
  registerUpdateIpc({
    ipcMain: deps.ipcMain,
    getMainWindow: deps.getMainWindow,
    getAppInfo,
    checkPiUpdate,
    installPiUpdate,
    checkForAppUpdate,
    openReleasePage,
    quitAndInstall,
    readChangelog,
  })
  registerPtyIpc({
    ipcMain: deps.ipcMain,
    hasPtyHost: deps.hasPtyHost,
    getPtyHost: deps.getPtyHost,
    getRemotePtyHost: deps.getRemotePtyHost,
    getCwd: () => threadCwdRegistry.resolveSafe(),
  })
  registerPreferencesIpc({
    ipcMain: deps.ipcMain,
    getPref: (key) => deps.getSessionIndex()?.getPref(key) ?? null,
    setPref: (key, value) => deps.getSessionIndex()?.setPref(key, value),
  })
  registerMobileAccessIpc({
    ipcMain: deps.ipcMain,
    getMobileAccess: deps.getMobileAccess ?? (() => null),
  })
  registerMobileApprovalIpc({
    ipcMain: deps.ipcMain,
    getQueue: deps.getMobileApprovals ?? (() => null),
  })
  registerLauncherIpc({
    ipcMain: deps.ipcMain,
    getPref: (key) => deps.getSessionIndex()?.getPref(key) ?? null,
    setPref: (key, value) => deps.getSessionIndex()?.setPref(key, value),
    getCwd: () => threadCwdRegistry.resolveSafe(),
  })
  registerInsightsIpc({
    ipcMain: deps.ipcMain,
    getSessionIndex: deps.getSessionIndex,
    getImprovementService: deps.getImprovementService,
  })
  registerProjectLearningIpc({
    ipcMain: deps.ipcMain,
    getService: deps.getProjectLearningService ?? (() => null),
    getMainWindow: deps.getMainWindow,
  })
  registerImprovementIpc({
    ipcMain: deps.ipcMain,
    getService: deps.getImprovementService ?? (() => null),
    getMainWindow: deps.getMainWindow,
  })
  registerRemoteIpc({
    ipcMain: deps.ipcMain,
    getMainWindow: deps.getMainWindow,
    getSessionIndex: deps.getSessionIndex,
    getRemoteConnections: deps.getRemoteConnections,
  })
  registerRunsIpc({ ipcMain: deps.ipcMain, getRunManager: deps.getRunManager ?? (() => null) })
  registerCompanionIpc({
    ipcMain: deps.ipcMain,
    getProjector: deps.getCompanionProjector ?? (() => null),
    showSiege: deps.showSiege ?? (() => undefined),
    activateProject: deps.activateCompanionProject ?? (() => undefined),
    showPetMenu: (event, projectPath) =>
      deps.getCompanionWindows?.()?.showPetMenu(event, projectPath),
    setPetPointerInteractive: (event, projectPath, interactive) =>
      deps.getCompanionWindows?.()?.setPetPointerInteractive(event, projectPath, interactive),
    openEvidence: deps.openCompanionEvidence ?? (() => undefined),
    getPetPacks: deps.getPetPacks ?? (() => null),
    setPetExpanded: (event, projectPath, expanded) =>
      deps.getCompanionWindows?.()?.setPetExpanded(event, projectPath, expanded),
    onProfileUpdated: deps.onCompanionProfileUpdated,
  })
  registerSoundIpc({ ipcMain: deps.ipcMain, playSoundEffectId })
  registerWorkbenchIpc({
    ipcMain: deps.ipcMain,
    getWorkbenchContext,
    updateTerminalOutput,
    updateVisibleFile,
  })
  registerAgentReviewIpc({
    ipcMain: deps.ipcMain,
    getCwd: () => threadCwdRegistry.resolveSafe(),
  })
  registerGitIpc({
    ipcMain: deps.ipcMain,
    getCwd: () => threadCwdRegistry.resolveSafe(),
    getDeferredWorkspace,
    getGitHost: deps.getGitHost,
    restartGitMonitoring: deps.restartGitMonitoring,
    filterBlockedPaths,
    confirmHighRiskMutation: deps.confirmHighRiskMutation,
    getCommitAgentContext: () => getCommitAgentContext(deps.getSessionIndex()),
    getRemoteConnections: deps.getRemoteConnections,
  })
  registerFileIpc({
    ipcMain: deps.ipcMain,
    getCwd: () => threadCwdRegistry.resolveSafe(),
    getMainWindow: deps.getMainWindow,
    getGitHost: deps.getGitHost,
    confirmHighRiskMutation: deps.confirmHighRiskMutation,
    getRemoteConnections: deps.getRemoteConnections,
  })
  registerSettingsIpc({
    ipcMain: deps.ipcMain,
    getAgentDir,
    getCwd: () => threadCwdRegistry.resolveSafe(),
    getSettings,
    saveSettings: writeSettings,
    createRequestId: deps.createRequestId,
    requestSidecar: deps.requestSidecar,
    sendSidecar: deps.sendSidecar,
  })
  registerSearchIpc({ ipcMain: deps.ipcMain, ensureFffInitialized: deps.ensureFffInitialized })
  registerResourcesIpc({
    ipcMain: deps.ipcMain,
    activeWorkspacePath,
    createRequestId,
    requestSidecar: async (message) => requirePiSidecar().request(message),
    isWorkspaceTrusted: (cwd) => deps.getSessionIndex()?.isWorkspaceTrusted(cwd) ?? false,
    getCwd: () => threadCwdRegistry.resolveSafe(),
  })
  registerCustomizationsIpc({
    ipcMain: deps.ipcMain,
    getAgentDir,
    getCwd: () => threadCwdRegistry.resolveSafe() ?? getDeferredWorkspace(),
    getCustomizationsHost: deps.getCustomizationsHost,
    isWorkspaceTrusted: (cwd) => deps.getSessionIndex()?.isWorkspaceTrusted(cwd) ?? false,
    confirmHighRiskMutation: deps.confirmHighRiskMutation,
  })
  registerSessionsIpc({
    ipcMain: deps.ipcMain,
    getMainWindow: deps.getMainWindow,
    outputBuffer: deps.outputBuffer,
    startSession,
    emitSessionError,
    ensureActiveSession,
    getSessionState,
    getSessionIndex: deps.getSessionIndex,
    activeWorkspacePath,
    createRequestId,
    sendSidecar: (message) => {
      if (message.type === 'prompt') {
        ensurePiSidecarStarted().send(message)
        return
      }
      requirePiSidecar().send(message)
    },
    requestSidecar: async (message) => requirePiSidecar().request(message),
    buildWorkbenchContextPrefix,
    confirmHighRiskMutation: deps.confirmHighRiskMutation,
    refreshSessionIndex,
    normalizeSessionReady,
    applySessionValues,
    startRun: (input, strategy) => {
      const manager = deps.getRunManager?.()
      if (!manager) throw new Error('Run manager is not ready')
      return manager.start(input, strategy)
    },
    pauseRunForThread: (threadId) => deps.getRunManager?.()?.pauseThread(threadId) ?? false,
    getRuns: () => deps.getRunManager?.()?.list() ?? [],
    startManagedRun: (input, task, source) => {
      const manager = deps.getRunManager?.()
      if (!manager) throw new Error('Run manager is not ready')
      return manager.startManaged(input, task, source)
    },
  })
  registerWorkspacesIpc({
    ipcMain: deps.ipcMain,
    getGitHost: deps.getGitHost,
    getSessionIndex: deps.getSessionIndex,
    getCustomizationsHost: deps.getCustomizationsHost,
    getAgentDir,
    confirmHighRiskMutation: deps.confirmHighRiskMutation,
  })
  registerSessionArchiveIpc({
    ipcMain: deps.ipcMain,
    getAgentDir,
    getActiveSessionFile: () => getSessionState()?.sessionFile ?? null,
    getActiveCwd: () => threadCwdRegistry.resolveSafe(),
    getProjectPath: (sessionPath) => {
      const manager = deps.getRunManager?.()
      const workspacePath = deps.getSessionIndex()?.getSessionWorkspace(sessionPath)
      const run =
        manager?.get(sessionPath) ??
        manager?.list().find((candidate) => candidate.managedTask?.worktreePath === workspacePath)
      return run?.managedTask?.repositoryRoot ?? null
    },
    isProtectedSession: (sessionPath) =>
      deps.getImprovementService?.()?.isControlSession(sessionPath) ?? false,
    startSession,
    refreshSessionIndex: () => refreshSessionIndex(null),
    emitOutputLine: deps.emitOutputLine,
  })
  registerThemeIpc(deps.ipcMain)
  registerDiagnosticsIpc({
    ipcMain: deps.ipcMain,
    getSessionState,
    getDeferredWorkspace,
    getSessionIndex: deps.getSessionIndex,
    getCustomizationsHost: deps.getCustomizationsHost,
    getGitHost: deps.getGitHost,
    getPiSidecarHost,
    getWorkerDiagnostics,
    getRuns: () => (deps.getRunManager?.()?.list() ?? []) as Record<string, unknown>[],
  })
}
