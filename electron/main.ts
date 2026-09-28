import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { app, BrowserWindow, dialog, ipcMain, Menu, Tray } from 'electron'
import type { GitStatusResult, OutputLine } from '../src/lib/ipc'
import { IPC } from '../src/lib/ipc'
import { registerMainIpcHandlers } from './ipc/register'
import { MobileAccessService } from './mobile/access'
import { MobileApprovalAuthority, MobileApprovalQueue } from './mobile/approval'
import { MobileApprovalV2Broker } from './mobile/approvalBroker'
import { MobileApprovalV2Authority } from './mobile/approvalV2'
import { listArchivedMobileThreads } from './mobile/archive'
import { MobileAttachmentStore } from './mobile/attachments'
import { projectMobileAttention } from './mobile/attention'
import { MobileGlobalControl } from './mobile/control'
import { findMobileThreadBySessionId, MobileSessionController } from './mobile/controller'
import { MobileFactoryStatus } from './mobile/factoryStatus'
import { MobileGateway, projectProjects, projectThreads } from './mobile/gateway'
import { MobileGitReads } from './mobile/gitReads'
import { createInactiveSession, createInactiveWorktreeSession } from './mobile/manage'
import { OperationalReadModel } from './mobile/operations'
import { MobileProjection } from './mobile/projection'
import { projectMobileOrigin } from './mobile/projectOrigin'
import { projectMobileReviewDiff, projectMobileReviewSummary } from './mobile/review'
import { scopesForEditorGrantBundle } from './mobile/scopePolicy'
import { MobileScopeUpgradeAuthority } from './mobile/scopeUpgrade'
import { MobileServiceLinks } from './mobile/serviceLinks'
import { MobileStartupGate } from './mobile/startup'
import { type MobileProjectRef, MobileStore } from './mobile/store'
import { ensureTailscaleReady } from './mobile/tailscale'
import { authorizeMobileAgentTool, isCurrentMobileToolBinding } from './mobile/toolAuthority'
import { recoverMobileV2GitRequest } from './mobile/v2Git'
import { createMobileV2Router } from './mobile/v2Router'
import { recoverMobileV2WorkspaceRequest } from './mobile/v2Workspace'
import { MobileWorkspaceService } from './mobile/workspaceService'
import { closeMobileWorkspaceBeforeStore } from './mobile/workspaceShutdown'
import { createSidecarMessageHandler } from './pi/messages'
import type { SidecarCommand, SidecarMessage } from './pi/sidecar'
import { checkPiUpdate } from './pi/updater'
import { RemoteConnectionManager } from './remote/connectionManager'
import { parseRemoteWorkspace } from './remote/fileTree'
import { remoteGitStatus } from './remote/git'
import { RunManager } from './runs/manager'
import { RunStore } from './runs/store'
import { resolveAgentDir } from './services/agentDir'
import { getAgentReviewSummary } from './services/agentReview'
import { startArtifactWatcher } from './services/artifactWatcher'
import { CompanionProjector } from './services/companionProjector'
import { CompanionStore } from './services/companionStore'
import { CompanionWindows } from './services/companionWindows'
import { recordDiagnosticError } from './services/diagnostics'
import { bootstrapE2eWorkspace } from './services/e2eBootstrap'
import { handleImprovementControlRequest } from './services/improvementControl'
import { ImprovementService } from './services/improvementService'
import { ImprovementStore } from './services/improvementStore'
import { configureInstanceProfile } from './services/instanceProfile'
import {
  handleLocalFileProtocol,
  handlePetProtocol,
  registerLocalFileScheme,
} from './services/localFileProtocol'
import {
  ensureFffInitialized,
  getCustomizationsHost,
  getFffHost,
  getGitHost,
  getPtyHost,
  hasFffHost,
  hasGitHost,
  hasPtyHost,
} from './services/mainHosts'
import {
  emitSessionError,
  playSoundEffect,
  setMainWindow,
  setSessionIndex,
  showSystemNotification,
} from './services/notificationHost'
import { performanceTracker } from './services/performance'
import { PetPackStore } from './services/petPacks'
import { ProjectLearningService } from './services/projectLearningService'
import { ProjectLearningStore } from './services/projectLearningStore'
import { RemotePtyHost } from './services/remotePtyHost'
import { dockIconPath, enrichPathFromLoginShell } from './services/shellEnv'
import { markStartup } from './services/startupTrace'
import { startStatusWatchers } from './services/statusWatchers'
import { checkForAppUpdate, initAutoUpdater } from './services/updater'
import { createMainWindow } from './services/windowHost'
import { bindWebContents } from './services/workbenchContext'
import { pathIsInside } from './session/archivePaths'
import {
  activeWorkspacePath,
  applySessionReady,
  clearSessionState,
  createRequestId,
  getLiveThreadStates,
  getPiSidecarHost,
  getSessionState,
  isForegroundThread,
  normalizeSessionReady,
  refreshSessionIndex,
  resolveActiveCwd,
  resolveThreadCwd,
  sendToThread,
  sendToWorkspace,
  setOnMaybeCheckPiUpdate,
  setOnOutputLine,
  setOnRestartGitMonitoring,
  setOnSidecarMessage,
  setOnStopGitMonitoring,
  setSessionHostMainWindow,
  setSessionHostRemoteConnections,
  setSessionHostSessionIndex,
  showDeferredWorkspace,
  startSession,
} from './session/sessionHost'
import { SessionIndexStore } from './session/sessionIndex'

const currentDir = path.dirname(fileURLToPath(import.meta.url))
const _require = createRequire(import.meta.url)

// ── Login-shell PATH enrichment ──────────────────────────────────────────────
// macOS GUI apps launched from Finder/Dock receive a stripped PATH
// (/usr/bin:/bin:/usr/sbin:/sbin) that omits nvm, Homebrew, etc.
// We run the user's login shell once at startup to harvest the full PATH
// so subprocesses (npm, git, node) can be found regardless of launch method.
enrichPathFromLoginShell()

const instanceProfile = configureInstanceProfile(process.argv)
app.setName(instanceProfile.candidate ? `OpenPi ${instanceProfile.id}` : 'OpenPi')
app.setAppUserModelId(`dev.openpi.app.${instanceProfile.id}`)
if (!app.requestSingleInstanceLock()) app.quit()

async function confirmHighRiskMutation(options: {
  title: string
  message: string
  detail: string
}): Promise<boolean> {
  if (!mainWindow) return false
  const result = await dialog.showMessageBox(mainWindow, {
    type: 'warning',
    title: options.title,
    message: options.message,
    detail: options.detail,
    buttons: ['Cancel', 'Approve'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  })
  return result.response === 1
}

// ─── Session state ─────────────────────────────────────────────────────────────
// Module state is owned by sessionHost.ts; main.ts reads it via getters.
// The lazy-import promises below are local since they bridge to Electron-main
// module resolution, not session lifecycle.

let mainWindow: BrowserWindow | null = null
let sessionIndex: SessionIndexStore | null = null
let remoteConnections: RemoteConnectionManager | null = null
let remotePtyHost: RemotePtyHost | null = null
let runManager: RunManager | null = null
let runStore: RunStore | null = null
let companionProjector: CompanionProjector | null = null
let companionStore: CompanionStore | null = null
let petPacks: PetPackStore | null = null
let companionWindows: CompanionWindows | null = null
let projectLearning: ProjectLearningService | null = null
let projectLearningStore: ProjectLearningStore | null = null
let improvement: ImprovementService | null = null
let improvementStore: ImprovementStore | null = null
let mobileStore: MobileStore | null = null
const mobileOperationalModel = new OperationalReadModel()
let mobileProjection: MobileProjection | null = null
let mobileController: MobileSessionController | null = null
let mobileApprovalAuthority: MobileApprovalAuthority | null = null
let mobileApprovalV2Broker: MobileApprovalV2Broker | null = null
let mobileApprovalV2Authority: MobileApprovalV2Authority | null = null
let mobileScopeUpgradeAuthority: MobileScopeUpgradeAuthority | null = null
const mobileControl = new MobileGlobalControl()
let mobileGateway: MobileGateway | null = null
let mobileAccess: MobileAccessService | null = null
let mobileAttachments: MobileAttachmentStore | null = null
let mobileWorkspace: MobileWorkspaceService | null = null
let mobileGit: MobileGitReads | null = null
let mobileFactoryStatus: MobileFactoryStatus | null = null
let mobileServiceLinks: MobileServiceLinks | null = null
let mobileWorkspaceShutdown: Promise<void> | null = null
let mobileWorkspaceShutdownComplete = false
const mobileApprovals = new MobileApprovalQueue()
let tray: Tray | null = null
let quitting = false

function shutdownMobileWorkspace(): Promise<void> {
  if (mobileWorkspaceShutdown) return mobileWorkspaceShutdown
  const workspace = mobileWorkspace
  const store = mobileStore
  mobileWorkspaceShutdown = closeMobileWorkspaceBeforeStore(workspace, store)
    .catch(() => undefined)
    .finally(() => {
      if (mobileWorkspace === workspace) mobileWorkspace = null
      if (mobileStore === store) mobileStore = null
    })
  return mobileWorkspaceShutdown
}

function broadcastMobileThreadEvent(threadId: string, payload: Record<string, unknown>): void {
  const gateway = mobileGateway
  const store = mobileStore
  const projection = mobileProjection
  if (!gateway || !store || !projection) return
  const live = getLiveThreadStates().find((item) => item.threadId === threadId)
  const mobileThread = live?.sessionId ? findMobileThreadBySessionId(store, live.sessionId) : null
  if (!mobileThread) return
  const snapshot = projection.snapshot(mobileThread.threadId)
  gateway.broadcast({
    kind: 'event',
    threadId: mobileThread.threadId,
    epoch: snapshot.epoch,
    revision: snapshot.revision,
    payload,
  })
}

function broadcastMobileOperationsEvent(syncIndex = false): void {
  if (!refreshMobileOperationalModel(syncIndex)) return
  mobileGateway?.broadcast({
    kind: 'event',
    requiredScope: 'operations:read',
    payload: { type: 'operations_changed' },
  })
}

function syncMobileIndex(): void {
  const store = mobileStore
  const index = sessionIndex
  if (!store || !index) return
  const knownSessionPaths = new Set<string>()
  for (const workspace of index.listWorkspaces()) {
    let workspaceProject = store
      .listProjects()
      .find((candidate) => pathsEqual(candidate.workspacePath, workspace.path))
    // Mobile discovery must not silently hide older, archived, or pinned chats.
    // The desktop index already bounds each query to 500 rows; walk it in pages
    // so the gateway can expose the complete indexed catalog without loading an
    // unbounded result set into memory.
    const pageSize = 500
    for (let offset = 0; ; offset += pageSize) {
      const page = index.listSessions(
        { showRecent: false, sortBy: 'updated', limit: pageSize, offset },
        null,
        workspace.path
      )
      for (const session of page) {
        knownSessionPaths.add(session.path)
        const existing = store.getThreadBySessionPath(session.path)
        let project = store
          .listProjects()
          .find((candidate) => candidate.projectId === existing?.projectId)
        if (!project) {
          if (!workspaceProject)
            workspaceProject = store.ensureProject(workspace.path, workspace.displayName)
          project = workspaceProject
        }
        store.ensureThread({
          projectId: project.projectId,
          sessionPath: session.path,
          sessionId: session.id,
          title: session.title,
          updatedAt: session.updatedAt,
        })
      }
      if (page.length < pageSize) break
    }
    if (!workspaceProject) store.ensureProject(workspace.path, workspace.displayName)
  }
  for (const state of getLiveThreadStates()) {
    if (!state.sessionFile || !state.sessionId) continue
    const project = store.ensureProject(state.cwd, path.basename(state.cwd) || 'Project')
    store.ensureThread({
      projectId: project.projectId,
      sessionPath: state.sessionFile,
      sessionId: state.sessionId,
      title: index.getSessionTitle(state.sessionFile) ?? 'Untitled session',
      updatedAt: new Date().toISOString(),
    })
    knownSessionPaths.add(state.sessionFile)
  }
  const workspaces = index.listWorkspaces()
  for (const archived of listArchivedMobileThreads(resolveAgentDir())) {
    const workspace = workspaces.find((candidate) =>
      pathsEqual(candidate.path, archived.workspacePath)
    )
    if (!workspace) continue
    const project = store.ensureProject(workspace.path, workspace.displayName)
    store.ensureThread({
      projectId: project.projectId,
      sessionPath: archived.sessionPath,
      sessionId: archived.sessionId,
      title: archived.title,
      updatedAt: archived.updatedAt,
    })
    knownSessionPaths.add(archived.sessionPath)
  }
  store.pruneThreads(knownSessionPaths)
}

async function refreshMobileIndex(): Promise<void> {
  await refreshSessionIndex(null)
  syncMobileIndex()
}

function pathsEqual(left: string, right: string): boolean {
  return process.platform === 'win32'
    ? left.toLocaleLowerCase() === right.toLocaleLowerCase()
    : left === right
}

function mobileProjectRefs(syncIndex = true): MobileProjectRef[] {
  if (syncIndex) syncMobileIndex()
  if (!mobileStore || !sessionIndex) return []
  return mobileStore.listProjects().map((project) => {
    const threads = mobileStore?.listThreads(project.projectId) ?? []
    const threadStatuses = threads.map(
      (thread) => mobileProjection?.status(thread.threadId) ?? 'ready_to_review'
    )
    const lastActivityAt = threads
      .map((thread) => thread.updatedAt)
      .sort((left, right) => right.localeCompare(left))[0]
    const remote = sessionIndex?.getRemoteWorkspace(project.workspacePath) ?? null
    const origin = projectMobileOrigin(
      project,
      remote,
      Boolean(
        remote &&
          remoteConnections?.list().some((connection) => connection.id === remote.connectionId)
      )
    )
    return {
      ...origin,
      lastActivityAt: lastActivityAt ?? null,
      activeSessionCount: threadStatuses.filter(
        (status) => status === 'working' || status === 'needs_input'
      ).length,
      attentionCount: threadStatuses.filter((status) => status === 'needs_input').length,
      createIntents: runManager ? (['ask', 'plan', 'run'] as const) : (['ask', 'plan'] as const),
    }
  })
}

function mobilePinnedSessionPaths(): Set<string> {
  const raw = sessionIndex?.getPref('pinned_sessions')
  if (!raw) return new Set()
  try {
    const parsed: unknown = JSON.parse(raw)
    return new Set(
      Array.isArray(parsed)
        ? parsed.filter((value): value is string => typeof value === 'string')
        : []
    )
  } catch {
    return new Set()
  }
}

function refreshMobileOperationalModel(syncIndex = false): boolean {
  const store = mobileStore
  const controller = mobileController
  if (!store || !controller) return false
  const startedAt = performanceTracker.now()
  if (syncIndex) syncMobileIndex()
  const projects = mobileProjectRefs(false)
  const pinnedSessionPaths = mobilePinnedSessionPaths()
  const threads = projects.flatMap((project) =>
    projectThreads(
      store.listThreads(project.projectId),
      (threadId) => mobileProjection?.status(threadId) ?? 'could_not_finish',
      (threadId) => controller.capabilities(threadId),
      (threadId) => {
        const sessionPath = store.getThread(threadId)?.sessionPath
        return sessionPath ? pinnedSessionPaths.has(sessionPath) : false
      },
      (threadId) => mobileProjection?.lifecycle(threadId),
      (threadId) => mobileProjection?.activity(threadId) ?? null
    ).map((thread) => {
      const reviewSummary = controller.reviewSummary(thread.threadId)
      return reviewSummary ? { ...thread, reviewSummary } : thread
    })
  )
  const changed = mobileOperationalModel.refresh(
    projects,
    threads,
    projectMobileAttention(projects, threads, mobileApprovals.listPending()),
    store
  )
  performanceTracker.record('overview_refresh', performanceTracker.now() - startedAt)
  return changed
}

function setMobilePinnedSessionPath(sessionPath: string, pinned: boolean): void {
  if (!sessionIndex) return
  const paths = mobilePinnedSessionPaths()
  if (pinned) paths.add(sessionPath)
  else paths.delete(sessionPath)
  sessionIndex.setPref('pinned_sessions', JSON.stringify([...paths]))
}

function setMobileArchivedSessionPath(sessionPath: string, archived: boolean): void {
  const sessionsDir = path.resolve(resolveAgentDir(), 'sessions')
  const source = path.resolve(sessionPath)
  if (!pathIsInside(sessionsDir, source)) throw new Error('thread unavailable')
  const target = archived ? `${source}.archived` : source.replace(/\.archived$/u, '')
  if (target === source || !pathIsInside(sessionsDir, target)) throw new Error('thread unavailable')
  fs.renameSync(source, target)
}

// ── Output ring buffer ─────────────────────────────────────────────────
// Lines emitted before the Output pane opens are held here so they are
// replayed when the renderer calls GET_OUTPUT_BUFFER on mount.
const OUTPUT_BUFFER_MAX = 500
const outputBuffer: OutputLine[] = []

function emitOutputLine(line: OutputLine): void {
  outputBuffer.push(line)
  if (outputBuffer.length > OUTPUT_BUFFER_MAX) outputBuffer.shift()
  mainWindow?.webContents.send(IPC.OUTPUT_APPEND, line)
}

// Capture main-process crashes and forward them to the Output pane,
// then exit so Electron doesn't run in a corrupted state.
process.on('uncaughtException', (err: Error) => {
  recordDiagnosticError('main', 'uncaught_exception', err)
  const text = `[crash] ${err.message}${err.stack ? `\n${err.stack}` : ''}`
  process.stderr.write(`[main] uncaughtException: ${err.stack ?? err.message}\n`)
  emitOutputLine({ level: 'error', text, ts: Date.now() })
  // Give the IPC channel one tick to flush before hard-exit.
  setImmediate(() => app.exit(1))
})
process.on('unhandledRejection', (reason: unknown) => {
  recordDiagnosticError('main', 'unhandled_rejection', reason)
  const text =
    reason instanceof Error
      ? `[rejection] ${reason.message}${reason.stack ? `\n${reason.stack}` : ''}`
      : `[rejection] ${String(reason)}`
  process.stderr.write(`[main] unhandledRejection: ${text}\n`)
  emitOutputLine({ level: 'warn', text, ts: Date.now() })
  // Unhandled rejections are non-fatal — log and continue.
})

let remoteGitPollTimer: ReturnType<typeof setInterval> | null = null

async function restartGitMonitoring(cwd: string): Promise<void> {
  if (remoteGitPollTimer) {
    clearInterval(remoteGitPollTimer)
    remoteGitPollTimer = null
  }
  if (cwd.startsWith('ssh://')) {
    const location = parseRemoteWorkspace(cwd)
    const manager = remoteConnections
    if (!location || !manager) return
    let pollInFlight = false
    const poll = async () => {
      if (pollInFlight) return
      pollInFlight = true
      try {
        const status = await remoteGitStatus(manager, cwd)
        if (status) mainWindow?.webContents.send(IPC.GIT_STATUS_CHANGED, status)
        mainWindow?.webContents.send(IPC.FILE_TREE_CHANGED)
      } catch {
        // A disconnected SSH workspace is retried on the next poll.
      } finally {
        pollInFlight = false
      }
    }
    void poll()
    remoteGitPollTimer = setInterval(() => void poll(), 3_000)
    return
  }
  const git = await getGitHost()
  git.startGitPoll(cwd, (status: GitStatusResult) => {
    mainWindow?.webContents.send(IPC.GIT_STATUS_CHANGED, status)
  })
  git.startFileTreeWatch(cwd, () => {
    mainWindow?.webContents.send(IPC.FILE_TREE_CHANGED)
  })
}

async function maybeCheckPiUpdateOnStartup(): Promise<void> {
  if (sessionIndex?.getPref('updates.check_on_startup') === 'false') return

  const result = await checkPiUpdate()
  if (result.updateAvailable) {
    const line: OutputLine = {
      level: 'info',
      text: `[updates] Pi ${result.latestVersion} is available; current bundled SDK is ${result.currentVersion}.`,
      ts: Date.now(),
    }
    emitOutputLine(line)
  }
}

// ─── Session host ──────────────────────────────────────────────────────────────

const handleSidecarMessage = createSidecarMessageHandler({
  getMainWindow: () => mainWindow,
  normalizeSessionReady,
  applySessionReady: (ready, cwd, threadId) => {
    applySessionReady(ready, cwd, threadId)
    mobileStartup.onSessionReady()
    companionProjector?.ensure(cwd, path.basename(cwd) || cwd)
    companionWindows?.setActive(cwd)
    if (threadId) {
      sendToThread(threadId, {
        type: 'set_project_memory',
        enabled: projectLearning?.recallEnabled(cwd) ?? false,
      })
    }
  },
  refreshSessionIndex,
  resolveActiveCwd,
  resolveThreadCwd,
  isForegroundThread,
  showSystemNotification,
  playSoundEffect,
  getGitHost,
  emitSessionError,
  emitOutputLine,
  onRunEvent: (threadId, event) => {
    performanceTracker.observeSessionEvent(threadId, event)
    runManager?.onEvent(threadId, event)
    if (event.type === 'agent_settled')
      runManager?.learningSettled(
        threadId,
        'The learning turn settled without a persisted submission.'
      )
    const projectPath = resolveThreadCwd(threadId)
    if (!projectPath) return
    companionProjector?.ensure(projectPath, path.basename(projectPath) || projectPath)
    if (event.type === 'agent_start')
      companionProjector?.setSessionActivity(projectPath, threadId, true)
    if (event.type === 'agent_end' || event.type === 'agent_settled')
      companionProjector?.setSessionActivity(projectPath, threadId, false)
    if (
      event.type === 'extension_error' ||
      (event.type === 'auto_retry_end' && event.success === false)
    )
      companionProjector?.setSessionActivity(
        projectPath,
        threadId,
        true,
        String(event.message ?? event.finalError ?? 'Agent error').slice(0, 240)
      )
    if (
      event.type === 'agent_start' ||
      event.type === 'agent_end' ||
      event.type === 'agent_settled' ||
      event.type === 'extension_error' ||
      event.type === 'auto_retry_end'
    )
      broadcastMobileOperationsEvent(event.type === 'agent_start')
  },
  onMobileEvent: (threadId, epoch, event) => {
    const state = getLiveThreadStates().find((item) => item.threadId === threadId)
    const mobileThread = state?.sessionId
      ? mobileStore
        ? findMobileThreadBySessionId(mobileStore, state.sessionId)
        : null
      : null
    if (!mobileThread || !mobileProjection || !mobileGateway) return
    if (mobileProjection.applyEvent(mobileThread.threadId, epoch, event)) {
      broadcastMobileThreadEvent(threadId, { type: event.type ?? 'state_changed' })
      broadcastMobileOperationsEvent()
    }
  },
  onRunControl: (threadId, event) => {
    runManager?.onControl(threadId, event)
    if (!mobileStore || !mobileProjection || !mobileGateway) return
    const live = getLiveThreadStates().find((item) => item.threadId === threadId)
    const mobileThread = live?.sessionId
      ? findMobileThreadBySessionId(mobileStore, live.sessionId)
      : null
    if (!mobileThread) return
    if (event.type === 'input') {
      const run = runManager?.list().find((item) => item.threadId === threadId)
      mobileProjection.setPendingInput(
        mobileThread.threadId,
        event.payload.question,
        'run',
        run?.stateVersion
      )
    } else if (event.type === 'outcome' || event.type === 'continuation_ack') {
      mobileProjection.clearPendingInput(mobileThread.threadId)
    }
    broadcastMobileThreadEvent(threadId, { type: 'run_control', control: event.type })
    broadcastMobileOperationsEvent()
  },
  onProjectMemoryQuery: (threadId, request) => {
    const workspacePath = resolveThreadCwd(threadId)
    try {
      const matches = workspacePath
        ? (projectLearning?.recall(workspacePath, request.query, request.kinds, request.limit) ??
          [])
        : []
      sendToThread(threadId, {
        type: 'project_memory_result',
        requestId: request.requestId,
        matches,
      })
    } catch (error) {
      sendToThread(threadId, {
        type: 'project_memory_result',
        requestId: request.requestId,
        matches: [],
        error: error instanceof Error ? error.message : String(error),
      })
    }
  },
  onRunLearningSubmission: (threadId, requestId, submission) => {
    const run = runManager
      ?.list()
      .find((item) => item.id === submission.runId && item.threadId === threadId)
    const respond = (error?: string) =>
      sendToThread(threadId, {
        type: 'run_learning_result',
        requestId,
        ...(error ? { error } : {}),
      })
    try {
      if (!run || !projectLearning || !runManager)
        throw new Error('The Run is no longer available.')
      runManager.submitLearnings(run.id, submission)
      const context = runManager.learningContext(run.id)
      if (!context) throw new Error('The Run no longer matches the accepted learning contract.')
      projectLearning.submitRunLearnings(run.workspacePath, submission, context.evidenceUris)
      runManager.completeLearningSubmission(
        run.id,
        true,
        'Learning proposals persisted for human review.'
      )
      respond()
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      if (run) runManager?.completeLearningSubmission(run.id, false, detail)
      emitOutputLine({
        level: 'warn',
        text: `[learning] ${detail}`,
        ts: Date.now(),
      })
      respond(detail)
    }
  },
  onRunLearningRejected: (threadId, requestId, reason) =>
    sendToThread(threadId, { type: 'run_learning_result', requestId, error: reason }),
  onImprovementRequest: (threadId, requestId, request) => {
    const respond = (text: string, error?: string) =>
      sendToThread(threadId, {
        type: 'improvement_result',
        requestId,
        text,
        ...(error ? { error } : {}),
      })
    try {
      if (!improvement?.isControlWorkspace(resolveThreadCwd(threadId)))
        throw new Error('Self-improvement tools are available only in the pinned control room.')
      respond(handleImprovementControlRequest(improvement, request))
    } catch (error) {
      respond('', error instanceof Error ? error.message : String(error))
    }
  },
  onRunWorkerLost: (threadId, reason) => {
    runManager?.onWorkerLost(threadId, reason)
    broadcastMobileOperationsEvent()
  },
  onSessionErrorObserved: (threadId, message, _code) => {
    const projectPath = resolveThreadCwd(threadId)
    if (!projectPath) return
    companionProjector?.setSessionActivity(projectPath, threadId, true, message.slice(0, 240))
  },
  onReviewChanged: (cwd) => {
    const startedAt = performanceTracker.now()
    companionProjector?.syncReview(cwd, getAgentReviewSummary(cwd).changes)
    performanceTracker.record('git_review', performanceTracker.now() - startedAt)
  },
  onRemotePolicyRequest: (threadId, request) => {
    const workspacePath = resolveThreadCwd(threadId)
    const mobileThread = mobileStore?.getThread(request.context.threadId) ?? null
    const runtimeThread = getLiveThreadStates().find((candidate) => candidate.threadId === threadId)
    const device =
      mobileStore
        ?.listDevices()
        .find((candidate) => candidate.deviceId === request.context.deviceId) ?? null
    const bindingIsCurrent = isCurrentMobileToolBinding(
      threadId,
      workspacePath,
      request.context.threadId,
      runtimeThread
        ? { sessionPath: runtimeThread.sessionFile, sessionId: runtimeThread.sessionId }
        : null,
      mobileThread
        ? { sessionPath: mobileThread.sessionPath, sessionId: mobileThread.sessionId }
        : null
    )
    const durableDecision = bindingIsCurrent
      ? authorizeMobileAgentTool(request, {
          device,
          workspacePath: workspacePath ?? '',
          remoteWorkspace: Boolean(sessionIndex?.getRemoteWorkspace(workspacePath ?? '')),
          activeGoalRun: Boolean(
            runStore
              ?.list()
              .some((run) => run.threadId === threadId && run.lifecycle !== 'terminal')
          ),
        })
      : Promise.resolve(false)
    void durableDecision.then((approvedByGrant) => {
      if (approvedByGrant) {
        sendToThread(threadId, {
          type: 'remote_policy_response',
          requestId: request.requestId,
          approved: true,
        })
        return
      }
      const pending = mobileApprovals.request(request)
      broadcastMobileThreadEvent(threadId, { type: 'attention_changed' })
      void pending.then((approved) => {
        sendToThread(threadId, {
          type: 'remote_policy_response',
          requestId: request.requestId,
          approved,
        })
      })
    })
  },
})

// ─── IPC handlers ──────────────────────────────────────────────────────────────

function registerHandlers(): void {
  registerMainIpcHandlers({
    ipcMain,
    getMainWindow: () => mainWindow,
    outputBuffer,
    getSessionIndex: () => sessionIndex,
    getRemoteConnections: () => remoteConnections,
    getCustomizationsHost,
    getFffHost,
    ensureFffInitialized,
    getGitHost,
    restartGitMonitoring,
    hasPtyHost,
    getPtyHost,
    getRemotePtyHost: () => remotePtyHost,
    confirmHighRiskMutation,
    emitOutputLine,
    createRequestId,
    requestSidecar: <T extends SidecarMessage>(message: SidecarCommand & { requestId: string }) =>
      getPiSidecarHost()?.request<T>(message) ??
      Promise.reject(new Error('Pi sidecar not running')),
    sendSidecar: (message: SidecarCommand) => {
      getPiSidecarHost()?.send(message)
    },
    getRunManager: () => runManager,
    getCompanionProjector: () => companionProjector,
    showSiege: () => companionWindows?.showSiege(),
    getCompanionWindows: () => companionWindows,
    activateCompanionProject: (projectPath) => companionWindows?.activateProject(projectPath),
    openCompanionEvidence: (projectPath, evidenceUri) =>
      companionWindows?.openEvidence(projectPath, evidenceUri),
    onCompanionProfileUpdated: (profile) => {
      const command: SidecarCommand = {
        type: 'set_project_memory',
        enabled: projectLearning?.recallEnabled(profile.projectPath) ?? false,
      }
      sendToWorkspace(profile.projectPath, command)
      for (const run of runManager?.list() ?? []) {
        if (run.managedTask?.repositoryRoot === profile.projectPath)
          sendToWorkspace(run.managedTask.worktreePath, command)
      }
    },
    getPetPacks: () => petPacks,
    getProjectLearningService: () => projectLearning,
    getImprovementService: () => improvement,
    getMobileAccess: () => mobileAccess,
    getMobileApprovals: () => mobileApprovals,
  })
}

// ─── Window ────────────────────────────────────────────────────────────────────

function createWindow(): void {
  mainWindow = createMainWindow({
    currentDir,
    getPtyHost,
    getRemotePtyHost: () => remotePtyHost,
    getSessionIndex: () => sessionIndex,
    showDeferredWorkspace,
    resumeSession: (cwd: string, sessionFile: string) => startSession(cwd, { sessionFile }),
    refreshSessionIndex,
    onClosed: () => {
      mainWindow = null
    },
  })
  mainWindow.on('close', (event) => {
    if (quitting) return
    event.preventDefault()
    mainWindow?.hide()
  })
}

function startMobileBridge(): void {
  syncMobileIndex()
  refreshMobileOperationalModel()
  void ensureTailscaleReady()
    .then(() => mobileAccess?.startFromPrefs())
    .catch((error) => {
      recordDiagnosticError('mobile', 'gateway_start_failed', error)
    })
}

const mobileStartup = new MobileStartupGate(startMobileBridge)

// ─── Local file protocol — safe image serving from renderer ─────────────────────
// Registers localfile:// so the sandboxed renderer can load arbitrary
// local images without CSP / sandbox restrictions. Must run before app is ready.
registerLocalFileScheme()

// ─── App lifecycle ─────────────────────────────────────────────────────────────────────────────────

app
  .whenReady()
  .then(() => {
    markStartup('ready')
    if (process.platform === 'darwin') app.dock?.setIcon(dockIconPath())

    handleLocalFileProtocol(() => getSessionState()?.cwd ?? null)
    handlePetProtocol(() => petPacks)

    sessionIndex = new SessionIndexStore(path.join(app.getPath('userData'), 'openpi.sqlite'))
    markStartup('session_index')
    companionStore = new CompanionStore(
      path.join(app.getPath('userData'), 'openpi-companion.sqlite')
    )
    projectLearningStore = new ProjectLearningStore(
      path.join(app.getPath('userData'), 'openpi-learning.sqlite')
    )
    projectLearning = new ProjectLearningService(
      projectLearningStore,
      sessionIndex,
      companionStore,
      (workspacePath) =>
        runManager?.list().find((run) => run.managedTask?.worktreePath === workspacePath)
          ?.managedTask?.repositoryRoot ?? workspacePath,
      () => runStore
    )
    projectLearning.subscribe((workspacePath) => {
      const enabled = projectLearning?.recallEnabled(workspacePath) ?? false
      sendToWorkspace(workspacePath, { type: 'set_project_memory', enabled })
    })
    improvementStore = new ImprovementStore(
      path.join(app.getPath('userData'), 'openpi-improvement.sqlite')
    )
    improvement = new ImprovementService(
      improvementStore,
      sessionIndex,
      path.join(app.getPath('userData'), 'self-improvement'),
      (cwd, sessionFile, preferredModel, improvementControl) =>
        startSession(cwd, {
          ...(sessionFile ? { sessionFile } : {}),
          ...(preferredModel ? { preferredModel } : {}),
          improvementControl,
        }),
      () => getSessionState()?.sessionFile ?? null
    )
    markStartup('desktop_services')
    petPacks = new PetPackStore(path.join(app.getPath('userData'), 'pets'))
    companionProjector = new CompanionProjector(companionStore)
    for (const workspace of sessionIndex.listWorkspaces()) {
      companionProjector.ensure(workspace.path, workspace.displayName)
      companionProjector.syncReview(workspace.path, getAgentReviewSummary(workspace.path).changes)
    }
    remoteConnections = new RemoteConnectionManager(sessionIndex)
    remotePtyHost = new RemotePtyHost(remoteConnections)
    runStore = new RunStore(path.join(app.getPath('userData'), 'openpi-runs.sqlite'))
    runStore.releaseRestartedRuns()
    runManager = new RunManager(runStore, sendToThread, (state) => {
      mainWindow?.webContents.send(IPC.RUN_CHANGED, state)
      companionProjector?.ensure(
        state.workspacePath,
        path.basename(state.workspacePath) || state.workspacePath
      )
      companionProjector?.syncRun(state)
    })
    markStartup('run_services')
    mobileStore = new MobileStore(path.join(app.getPath('userData'), 'openpi-mobile.sqlite'))
    mobileAttachments = new MobileAttachmentStore(
      path.join(app.getPath('userData'), 'mobile-attachments')
    )
    mobileWorkspace = new MobileWorkspaceService({
      store: mobileStore,
      getProjects: mobileProjectRefs,
      isWorkspaceTrusted: (workspacePath) =>
        sessionIndex?.isWorkspaceTrusted(workspacePath) ?? false,
      getRemoteConnections: () => remoteConnections,
      uploadRoot: path.join(app.getPath('userData'), 'mobile-workspace'),
    })
    mobileGit = new MobileGitReads({
      getProjects: mobileProjectRefs,
      getDevice: (deviceId) => mobileStore?.scopes.getDevice(deviceId) ?? null,
      isWorkspaceTrusted: (workspacePath) =>
        sessionIndex?.isWorkspaceTrusted(workspacePath) ?? false,
      mutations: mobileStore.gitMutations,
      commits: mobileStore.gitCommits,
      pushes: mobileStore.gitPushes,
      getApprovalBroker: () => mobileApprovalV2Broker,
    })
    const operationalAccess = {
      getProjects: mobileProjectRefs,
      getDevice: (deviceId: string) => mobileStore?.scopes.getDevice(deviceId) ?? null,
      isWorkspaceTrusted: (workspacePath: string) =>
        sessionIndex?.isWorkspaceTrusted(workspacePath) ?? false,
    }
    mobileFactoryStatus = new MobileFactoryStatus(operationalAccess)
    mobileServiceLinks = new MobileServiceLinks(operationalAccess)
    markStartup('mobile_services')
    mobileProjection = new MobileProjection()
    mobileController = new MobileSessionController(
      mobileStore,
      sessionIndex,
      mobileProjection,
      runManager,
      (workspacePath) => sessionIndex?.isWorkspaceTrusted(workspacePath) ?? false,
      remoteConnections,
      (workspacePath) => {
        return projectMobileReviewSummary(getAgentReviewSummary(workspacePath))
      },
      (workspacePath, ref) => projectMobileReviewDiff(getAgentReviewSummary(workspacePath), ref),
      {
        create: (workspacePath, title, _mode, checkout) =>
          checkout === 'worktree'
            ? createInactiveWorktreeSession(workspacePath, title)
            : createInactiveSession(workspacePath, title),
        setPinned: setMobilePinnedSessionPath,
        setArchived: setMobileArchivedSessionPath,
        refresh: refreshMobileIndex,
      },
      (request) => mobileApprovals.request(request),
      mobileAttachments
    )
    mobileGateway = new MobileGateway({
      store: mobileStore,
      listProjects: () => {
        return mobileProjectRefs()
      },
      listThreads: (projectId) => {
        syncMobileIndex()
        return mobileStore?.listThreads(projectId) ?? []
      },
      snapshot: (device, threadId) =>
        mobileController?.open(device, threadId) ??
        Promise.reject(new Error('internal unavailable')),
      dispatch: async (device, request) => {
        const controller = mobileController
        if (!controller) throw new Error('internal unavailable')
        switch (request.payload.op) {
          case 'projects.list':
            return projectProjects(mobileProjectRefs())
          case 'threads.list':
            syncMobileIndex()
            {
              const pinnedSessionPaths = mobilePinnedSessionPaths()
              return projectThreads(
                mobileStore?.listThreads(request.payload.projectId) ?? [],
                (threadId) => mobileProjection?.status(threadId) ?? 'could_not_finish',
                (threadId) => controller.capabilities(threadId),
                (threadId) => {
                  const sessionPath = mobileStore?.getThread(threadId)?.sessionPath
                  return sessionPath ? pinnedSessionPaths.has(sessionPath) : false
                },
                (threadId) => mobileProjection?.lifecycle(threadId),
                (threadId) => mobileProjection?.activity(threadId) ?? null
              )
            }
          case 'thread.open':
            return controller.open(device, request.payload.threadId)
          case 'sync':
            return {
              projects: projectProjects(mobileProjectRefs()),
              cursor: request.payload.cursor ?? 0,
            }
          case 'ping':
            return { ok: true }
          default: {
            const result = await controller.dispatch(device, request)
            if (
              request.payload.op === 'thread.rename' ||
              request.payload.op === 'thread.pin' ||
              request.payload.op === 'thread.archive' ||
              request.payload.op === 'thread.compact'
            ) {
              mobileProjection?.touch(request.threadId ?? '')
            }
            return result
          }
        }
      },
      dispatchV2: createMobileV2Router({
        getController: () => mobileController,
        getStore: () => mobileStore,
        getProjection: () => mobileProjection,
        getSessionIndex: () => sessionIndex,
        getRunManager: () => runManager,
        getApprovalAuthority: () => mobileApprovalAuthority,
        getApprovalV2Authority: () => mobileApprovalV2Authority,
        getScopeUpgradeAuthority: () => mobileScopeUpgradeAuthority,
        getAttachments: () => mobileAttachments,
        getGitReads: () => mobileGit,
        getWorkspaceReads: () => mobileWorkspace?.reads ?? null,
        getWorkspaceWrites: () => mobileWorkspace?.writes ?? null,
        getFactoryStatus: () => mobileFactoryStatus,
        getServiceLinks: () => mobileServiceLinks,
        getProjects: mobileProjectRefs,
        getPinnedSessionPaths: mobilePinnedSessionPaths,
        syncIndex: syncMobileIndex,
        approvals: mobileApprovals,
        control: mobileControl,
        operationalModel: mobileOperationalModel,
      }),
      recoverV2Request: async (device, request, session) => {
        const gitRecovery = await recoverMobileV2GitRequest(
          mobileGit,
          device,
          request,
          session.clientFeatures
        )
        return gitRecovery.kind !== 'none'
          ? gitRecovery
          : recoverMobileV2WorkspaceRequest(
              mobileWorkspace?.writes ?? null,
              device,
              request,
              session.clientFeatures
            )
      },
      onPresenceChanged: (deviceId, connectionId) =>
        mobileApprovalV2Authority?.invalidateConnection(deviceId, connectionId),
    })
    mobileApprovalAuthority = new MobileApprovalAuthority(
      mobileStore,
      mobileApprovals,
      mobileGateway.getInstanceId()
    )
    mobileScopeUpgradeAuthority = new MobileScopeUpgradeAuthority(
      mobileStore,
      mobileGateway.getInstanceId(),
      mobileStore.hostId()
    )
    mobileApprovalV2Broker = new MobileApprovalV2Broker()
    mobileApprovalV2Authority = new MobileApprovalV2Authority(
      mobileStore,
      mobileApprovalV2Broker,
      mobileGateway.getInstanceId(),
      mobileStore.hostId(),
      (deviceId, connectionId) =>
        mobileGateway?.presenceForConnection(deviceId, connectionId) ?? null
    )
    markStartup('mobile_authority')
    mobileAccess = new MobileAccessService({
      gateway: mobileGateway,
      store: mobileStore,
      getPref: (key) => sessionIndex?.getPref(key) ?? null,
      setPref: (key, value) => sessionIndex?.setPref(key, value),
      denyApprovalsForDevice: (deviceId) => mobileApprovals.denyDevice(deviceId),
      denyApprovalV2ForDevice: (deviceId) => mobileApprovalV2Authority?.invalidateDevice(deviceId),
      clearScopeUpgradesForDevice: (deviceId) =>
        mobileScopeUpgradeAuthority?.invalidateDevice(deviceId),
      clearAttachmentsForDevice: (deviceId) => mobileAttachments?.cancelDevice(deviceId),
      clearWorkspaceStateForDevice: (deviceId) => {
        mobileWorkspace?.clearDevice(deviceId)
        mobileGit?.clearDevice(deviceId)
      },
      issueEditorGrant: (deviceId, bundle) => {
        const authority = mobileScopeUpgradeAuthority
        if (!authority) throw new Error('Editor grants are unavailable.')
        authority.issue(deviceId, scopesForEditorGrantBundle(bundle))
      },
      removeEditorGrant: (deviceId) => {
        mobileScopeUpgradeAuthority?.setOptionalScopes(deviceId, [])
        mobileScopeUpgradeAuthority?.invalidateDevice(deviceId)
        mobileApprovalV2Authority?.invalidateDevice(deviceId)
      },
      resetEditorGrantKey: (deviceId) => {
        mobileScopeUpgradeAuthority?.reset(deviceId)
        mobileApprovalV2Authority?.invalidateDevice(deviceId)
      },
      confirmEditorGrant: async (device, grant) => {
        const scopes = scopesForEditorGrantBundle(grant.bundle).join(', ')
        const options = {
          type: 'warning' as const,
          buttons: ['Cancel', 'Grant access'],
          defaultId: 0,
          cancelId: 0,
          message: `Grant ${device.displayName} mobile editor access?`,
          detail: `This grants: ${scopes}. The phone must still sign the Desktop-issued offer.`,
        }
        const result = mainWindow
          ? await dialog.showMessageBox(mainWindow, options)
          : await dialog.showMessageBox(options)
        return result.response === 1
      },
    })
    setSessionIndex(sessionIndex)
    setSessionHostSessionIndex(sessionIndex)
    setSessionHostRemoteConnections(remoteConnections)

    // Wire sessionHost callbacks
    setOnSidecarMessage(handleSidecarMessage)
    setOnOutputLine(emitOutputLine)
    setOnRestartGitMonitoring((cwd) => void restartGitMonitoring(cwd))
    setOnStopGitMonitoring(() => {
      if (remoteGitPollTimer) {
        clearInterval(remoteGitPollTimer)
        remoteGitPollTimer = null
      }
      void getGitHost().then((host) => {
        host.stopFileTreeWatch()
        host.stopGitPoll()
      })
      void getFffHost().then((host) => host.destroyFff())
    })
    setOnMaybeCheckPiUpdate(() => {
      void maybeCheckPiUpdateOnStartup().catch((err) => {
        const line: OutputLine = {
          level: 'warn',
          text: `[updates] ${err instanceof Error ? err.message : String(err)}`,
          ts: Date.now(),
        }
        emitOutputLine(line)
      })
    })

    registerHandlers()
    markStartup('ipc_handlers')
    createWindow()
    markStartup('window_created')
    const lastWorkspace = sessionIndex.getLastWorkspace()
    const resumesSession = Boolean(
      lastWorkspace && sessionIndex.getLastSessionForWorkspace(lastWorkspace)
    )
    if (mainWindow) mobileStartup.afterFirstLoad(mainWindow.webContents, resumesSession)
    else startMobileBridge()
    bootstrapE2eWorkspace({
      mainWindow,
      startSession: (cwd, sessionFile) => startSession(cwd, { sessionFile }),
      refreshSessionIndex,
    })
    void remoteConnections.reconnectSaved()
    companionProjector?.rehydrate(runManager.list())
    if (companionProjector)
      companionWindows = new CompanionWindows({
        currentDir,
        projector: companionProjector,
        getMainWindow: () => mainWindow,
        activateProject: (projectPath) => showDeferredWorkspace(projectPath),
      })
    setMainWindow(mainWindow)
    setSessionHostMainWindow(mainWindow)
    tray = new Tray(dockIconPath())
    tray.setToolTip('OpenPi Project Pulse')
    tray.setContextMenu(
      Menu.buildFromTemplate([
        {
          label: 'Open OpenPi',
          click: () => {
            mainWindow?.show()
            mainWindow?.focus()
          },
        },
        { label: 'Show Project Pulse', click: () => companionWindows?.showAll() },
        { label: 'Hide Project Pulse', click: () => companionWindows?.hideAll() },
        { label: 'Open Activity Grid', click: () => companionWindows?.showSiege() },
        { type: 'separator' },
        {
          label: 'Quit OpenPi',
          click: () => {
            quitting = true
            app.quit()
          },
        },
      ])
    )

    // ── Auto-updater ─────────────────────────────────────────────────────────
    initAutoUpdater(mainWindow)

    // ── Workbench context bridge ─────────────────────────────────────────────
    if (mainWindow) bindWebContents(mainWindow.webContents)

    startStatusWatchers({
      getMainWindow: () => mainWindow,
      getSessionIndex: () => sessionIndex,
      getPiSidecarHost,
      checkForAppUpdate,
    })

    const artifactWatcher = startArtifactWatcher({
      getMainWindow: () => mainWindow,
      getWorkspacePath: () => activeWorkspacePath(),
    })

    app.on('before-quit', (event) => {
      if (!mobileWorkspaceShutdownComplete) {
        mobileApprovals.clear()
        mobileAccess?.destroy()
        mobileAccess = null
        mobileAttachments?.close()
        mobileAttachments = null
        if (mobileWorkspace || mobileStore) {
          event.preventDefault()
          void shutdownMobileWorkspace()
            .catch(() => undefined)
            .finally(() => {
              mobileWorkspaceShutdownComplete = true
              app.quit()
            })
          return
        }
        mobileWorkspaceShutdownComplete = true
      }
      artifactWatcher.stop()
      projectLearningStore?.close()
      improvementStore?.close()
    })
  })
  .catch((error: unknown) => {
    const detail = error instanceof Error ? (error.stack ?? error.message) : String(error)
    console.error('[startup] OpenPi failed before creating its main window:', detail)
    dialog.showErrorBox('OpenPi failed to start', detail)
    app.quit()
  })

app.on('window-all-closed', () => undefined)

app.on('second-instance', () => {
  mainWindow?.show()
  mainWindow?.focus()
})

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow()
})

app.on('quit', () => {
  quitting = true
  mobileApprovals.clear()
  mobileAccess?.destroy()
  mobileAccess = null
  mobileAttachments?.close()
  mobileAttachments = null
  void shutdownMobileWorkspace()
  companionWindows?.destroy()
  if (hasGitHost())
    void getGitHost().then((g) => {
      g.stopGitPoll()
      g.stopFileTreeWatch()
    })
  if (remoteGitPollTimer) clearInterval(remoteGitPollTimer)
  if (hasFffHost()) void getFffHost().then((host) => host.destroyFff())
  if (getPiSidecarHost()) void getPiSidecarHost()!.stop()
  if (remoteConnections) void remoteConnections.disconnectAll()
  clearSessionState()
  if (hasPtyHost()) void getPtyHost().then((p) => p.closeAll())
  remotePtyHost?.closeAll()
  sessionIndex?.close()
  companionStore?.close()
})
