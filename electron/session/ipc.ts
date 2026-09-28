import * as crypto from 'node:crypto'
import path from 'node:path'
import { type BrowserWindow, dialog, type IpcMain } from 'electron'
import type {
  BashExecutionResult,
  OutputLine,
  SessionHistoryPage,
  SessionInfo,
  SessionListItem,
  SessionReady,
  SessionStats,
  SessionTreeResponse,
  UsageSummary,
  WorkspaceInfo,
} from '../../src/lib/ipc'
import {
  compactSessionSchema,
  forkSessionSchema,
  IPC,
  newSessionSchema,
  openSessionSchema,
  readTaskSessionHistorySchema,
  resolveSubSessionPathSchema,
  sessionBashSchema,
  sessionInfoSchema,
  sessionListOptionsSchema,
  sessionMessagesRequestSchema,
  sessionPromptSchema,
  sessionTreeRequestSchema,
  setSessionNameSchema,
  usageSummaryRequestSchema,
} from '../../src/lib/ipc'
import type { CheckoutStrategy, RunState } from '../../src/lib/runs'
import { createWorktree, generateWorktreePath, getCurrentBranch } from '../git/worktree'
import type { SidecarCommand, SidecarMessage } from '../pi/sidecar'
import { CheckoutBusyError } from '../runs/manager'
import { cleanupManagedWorktree, createManagedWorktree } from '../runs/worktree'
import { performanceTracker } from '../services/performance'
import {
  readTaskSessionHistory,
  resolveMostRecentSubSessionPath,
  resolveSubSessionPath,
} from '../services/piTaskArtifacts'
import { highRiskShellReason } from '../services/shellEnv'
import type { SessionState } from '../session/sessionHost'
import type { SessionIndexStore } from '../session/sessionIndex'
import { emptyUsageSummary } from '../session/sessionUsage'
import {
  enrichProjectWorkspaces,
  enrichSessionProjects,
  projectWorkspaceScopes,
} from './sessionProjects'

interface ConfirmMutationOptions {
  title: string
  message: string
  detail: string
}

interface SessionsIpcDeps {
  ipcMain: IpcMain
  getMainWindow: () => BrowserWindow | null
  outputBuffer: readonly OutputLine[]
  startSession: (
    cwd: string,
    options?: {
      sessionFile?: string
      forkEntryId?: string
      worktreePath?: string
      rootCwd?: string
      taskPort?: number
    }
  ) => Promise<void>
  emitSessionError: (message: string) => void
  ensureActiveSession: () => Promise<SessionState | null>
  getSessionState: () => SessionState | null
  getSessionIndex: () => SessionIndexStore | null
  activeWorkspacePath: () => string | null
  createRequestId: () => string
  sendSidecar: (message: SidecarCommand) => void
  requestSidecar: <T extends SidecarMessage>(
    message: SidecarCommand & { requestId: string }
  ) => Promise<T>
  buildWorkbenchContextPrefix: () => string | null
  confirmHighRiskMutation: (options: ConfirmMutationOptions) => Promise<boolean>
  refreshSessionIndex: () => Promise<void>
  normalizeSessionReady: (payload: SessionReady) => SessionReady
  applySessionValues: (ready: SessionReady) => void
  startRun?: (
    input: {
      threadId: string
      sessionPath: string | null
      workspacePath: string
      text: string
      contextRefs: string[]
      modelId?: string
      providerId?: string
      thinkingLevel?: string | null
    },
    strategy: CheckoutStrategy
  ) => RunState
  startManagedRun?: (
    input: {
      threadId: string
      sessionPath: string | null
      workspacePath: string
      text: string
      contextRefs: string[]
      modelId?: string
      providerId?: string
      thinkingLevel?: string | null
    },
    task: Awaited<ReturnType<typeof createManagedWorktree>>,
    source: { threadId: string; sessionPath: string | null }
  ) => RunState
  pauseRunForThread?: (threadId: string) => boolean
  getRuns?: () => RunState[]
}

function emptySessionStats(): SessionStats {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    cost: 0,
    contextUsagePercent: null,
    contextTokens: null,
    contextWindow: null,
    sessionFile: null,
    sessionId: null,
    isStreaming: false,
    statsError: null,
  }
}

function injectWorkbenchPrefix(
  contextPrefix: string | undefined,
  buildWorkbenchContextPrefix: () => string | null
): string | undefined {
  const workbenchPrefix = buildWorkbenchContextPrefix()
  if (!workbenchPrefix) return contextPrefix
  return contextPrefix ? `${workbenchPrefix}\n${contextPrefix}` : workbenchPrefix
}

export function registerSessionsIpc(deps: SessionsIpcDeps): void {
  deps.ipcMain.handle(IPC.SEND_PROMPT, async (_event, raw: unknown): Promise<void> => {
    const request = raw as { text?: string }
    if (request.text) {
      const session = deps.getSessionState()
      if (session) performanceTracker.beginSend(session.threadId)
      deps.sendSidecar({ type: 'prompt', text: request.text })
    }
  })

  deps.ipcMain.handle(IPC.GET_OUTPUT_BUFFER, (): OutputLine[] => [...deps.outputBuffer])

  // SESSION_READY can be emitted during BrowserWindow did-finish-load, before
  // the renderer's subscription hook has mounted. Give the renderer a
  // read-only main-process snapshot so startup cannot strand it on Welcome.
  deps.ipcMain.handle(IPC.GET_BOOT_SESSION, () => {
    const state = deps.getSessionState()
    const cwd = state?.cwd ?? deps.activeWorkspacePath()
    if (!cwd) return null
    return {
      threadId: state?.threadId ?? 'bootstrap',
      foreground: true,
      ready: deps.normalizeSessionReady({
        cwd,
        sessionFile: state?.sessionFile ?? null,
        sessionId: state?.sessionId ?? null,
        sessionName: null,
        model: null,
        thinkingLevel: null,
      }),
    }
  })

  deps.ipcMain.handle(IPC.PICK_WORKSPACE, async () => {
    const mainWindow = deps.getMainWindow()
    if (!mainWindow) return { cancelled: true }
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Open Workspace',
      properties: ['openDirectory'],
      buttonLabel: 'Open Workspace',
    })
    if (result.canceled || !result.filePaths[0]) {
      return { cancelled: true }
    }
    const workspacePath = result.filePaths[0]
    try {
      await deps.startSession(workspacePath)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      deps.emitSessionError(message)
      throw new Error(`Couldn't open ${workspacePath}: ${message}`)
    }
    return { cancelled: false, path: workspacePath }
  })

  deps.ipcMain.handle(IPC.SESSION_PROMPT, async (_event, raw: unknown) => {
    if (!(await deps.ensureActiveSession())) return
    const { text, contextPrefix, intent, checkoutStrategy } = sessionPromptSchema.parse(raw)
    const session = deps.getSessionState()
    if (session) performanceTracker.beginSend(session.threadId)
    let run: RunState | undefined
    if (intent === 'run' && session) {
      if (session.cwd.startsWith('ssh://')) {
        throw new Error(
          'Managed isolated Runs are currently available for local Git workspaces only.'
        )
      }
      if (!deps.startManagedRun) throw new Error('Managed Run orchestration is not ready.')
      try {
        const sourceInfo = await deps.requestSidecar({
          type: 'get_session_info',
          requestId: deps.createRequestId(),
        })
        const sourceModel = sourceInfo.type === 'session_info_result' ? sourceInfo.info.model : null
        const sourceThinking =
          sourceInfo.type === 'session_info_result' ? sourceInfo.info.thinkingLevel : null
        const task = await createManagedWorktree({
          workspacePath: session.cwd,
          worktreeRoot: deps.getSessionIndex()?.getPref('runs.worktreeRoot') ?? null,
        })
        try {
          await deps.startSession(task.worktreePath, {
            worktreePath: task.worktreePath,
            rootCwd: task.repositoryRoot,
            taskPort: task.suggestedPort,
          })
        } catch (error) {
          await cleanupManagedWorktree(task).catch(() => undefined)
          throw error
        }
        const taskSession = deps.getSessionState()
        if (!taskSession) {
          throw new Error('Managed task session did not become ready.')
        }
        if (sourceModel) {
          const modelResult = await deps.requestSidecar({
            type: 'set_model',
            provider: sourceModel.provider,
            modelId: sourceModel.id,
            requestId: deps.createRequestId(),
          })
          if (modelResult.type !== 'model_set_result' || !modelResult.ok) {
            throw new Error(
              modelResult.type === 'model_set_result'
                ? (modelResult.message ?? 'The selected model could not be applied to the Run.')
                : 'The selected model could not be applied to the Run.'
            )
          }
        }
        if (sourceThinking) deps.sendSidecar({ type: 'set_thinking', level: sourceThinking })
        run = deps.startManagedRun(
          {
            threadId: taskSession.threadId,
            sessionPath: taskSession.sessionFile,
            workspacePath: task.worktreePath,
            text,
            contextRefs: contextPrefix ? [contextPrefix] : [],
            modelId: sourceModel?.id,
            providerId: sourceModel?.provider,
            thinkingLevel: sourceThinking,
          },
          task,
          { threadId: session.threadId, sessionPath: session.sessionFile }
        )
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        if (!message.includes('require a local Git repository')) throw error
      }
    }
    if (intent === 'run' && session && !run) {
      try {
        run = deps.startRun?.(
          {
            threadId: session.threadId,
            sessionPath: session.sessionFile,
            workspacePath: session.cwd,
            text,
            contextRefs: contextPrefix ? [contextPrefix] : [],
          },
          checkoutStrategy
        )
        if (run && checkoutStrategy === 'queue' && run.lifecycle === 'waiting') {
          return {
            accepted: false as const,
            reason: 'checkout_busy' as const,
            message: 'Run queued until the active Run releases this checkout.',
            runId: run.id,
          }
        }
      } catch (error) {
        if (error instanceof CheckoutBusyError) {
          return {
            accepted: false as const,
            reason: 'checkout_busy' as const,
            message: error.message,
          }
        }
        throw error
      }
    }
    const taskPrefix = run?.managedTask
      ? `You are working in OpenPi task ${run.managedTask.taskId}. Your private worktree is ${run.managedTask.worktreePath}. Use suggested development port ${run.managedTask.suggestedPort} when a port is needed. Do not run Git mutation commands; OpenPi owns commits and merging.`
      : undefined
    const mergedPrefix = [taskPrefix, contextPrefix]
      .filter((value): value is string => Boolean(value))
      .join('\n')
    const sendThreadId = run?.threadId ?? session?.threadId
    if (sendThreadId && sendThreadId !== session?.threadId)
      performanceTracker.beginSend(sendThreadId)
    deps.sendSidecar({
      type: 'prompt',
      text,
      contextPrefix: injectWorkbenchPrefix(
        mergedPrefix || undefined,
        deps.buildWorkbenchContextPrefix
      ),
      intent,
      runContext: run ? { id: run.id, epoch: 1, contractVersion: run.contractVersion } : undefined,
    })
    return { accepted: true as const }
  })

  deps.ipcMain.handle(IPC.SESSION_STEER, async (_event, raw: unknown) => {
    if (!(await deps.ensureActiveSession())) return
    const { text, contextPrefix } = sessionPromptSchema.parse(raw)
    const session = deps.getSessionState()
    if (session) performanceTracker.beginSend(session.threadId)
    deps.sendSidecar({
      type: 'steer',
      text,
      contextPrefix: injectWorkbenchPrefix(contextPrefix, deps.buildWorkbenchContextPrefix),
    })
  })

  deps.ipcMain.handle(IPC.SESSION_FOLLOW_UP, async (_event, raw: unknown) => {
    if (!(await deps.ensureActiveSession())) return
    const { text, contextPrefix } = sessionPromptSchema.parse(raw)
    const session = deps.getSessionState()
    if (session) performanceTracker.beginSend(session.threadId)
    deps.sendSidecar({
      type: 'follow_up',
      text,
      contextPrefix: injectWorkbenchPrefix(contextPrefix, deps.buildWorkbenchContextPrefix),
    })
  })

  deps.ipcMain.handle(
    IPC.SESSION_BASH,
    async (_event, raw: unknown): Promise<BashExecutionResult | undefined> => {
      if (!(await deps.ensureActiveSession())) return undefined
      const { command, excludeFromContext } = sessionBashSchema.parse(raw)
      const riskReason = highRiskShellReason(command)
      if (riskReason) {
        const approved = await deps.confirmHighRiskMutation({
          title: 'Confirm high-risk shell command',
          message: 'This shell command can mutate or delete data.',
          detail: `${riskReason}\n\nCommand:\n${command}`,
        })
        if (!approved) {
          return {
            output: 'Command cancelled by user.',
            exitCode: 130,
            cancelled: true,
            truncated: false,
          }
        }
      }
      const requestId = deps.createRequestId()
      const response = await deps.requestSidecar<Extract<SidecarMessage, { type: 'bash_result' }>>({
        type: 'execute_bash',
        requestId,
        command,
        excludeFromContext,
      })
      setTimeout(() => {
        void deps.refreshSessionIndex()
      }, 0)
      return response.result as BashExecutionResult
    }
  )

  deps.ipcMain.handle(IPC.SESSION_ABORT, async () => {
    const session = deps.getSessionState()
    if (!session) return
    if (deps.pauseRunForThread?.(session.threadId)) return
    deps.sendSidecar({ type: 'abort' })
  })

  deps.ipcMain.handle(IPC.GET_SESSION_STATS, async (): Promise<SessionStats> => {
    if (!deps.getSessionState()) return emptySessionStats()
    const response = await deps.requestSidecar<Extract<SidecarMessage, { type: 'stats_result' }>>({
      type: 'get_stats',
      requestId: deps.createRequestId(),
    })
    return response.stats as SessionStats
  })

  deps.ipcMain.handle(
    IPC.GET_USAGE_SUMMARY,
    async (_event, raw: unknown): Promise<UsageSummary> => {
      const request = usageSummaryRequestSchema.parse(raw)
      const sessionIndex = deps.getSessionIndex()
      if (!sessionIndex) return emptyUsageSummary(request)

      const activeSessionPath = deps.getSessionState()?.sessionFile ?? null
      await sessionIndex.refreshSessions(activeSessionPath, request.workspacePath)
      return sessionIndex.getUsageSummary(request)
    }
  )

  deps.ipcMain.handle(IPC.GET_WORKSPACES, async (): Promise<WorkspaceInfo[]> => {
    return enrichProjectWorkspaces(
      deps.getSessionIndex()?.listWorkspaces() ?? [],
      deps.getRuns?.() ?? []
    )
  })

  deps.ipcMain.handle(
    IPC.GET_SESSIONS,
    async (_event, raw: unknown): Promise<SessionListItem[]> => {
      const options = sessionListOptionsSchema.parse(raw)
      const workspacePath = options.workspacePath ?? deps.activeWorkspacePath()
      if (!workspacePath) return []

      const sessionIndex = deps.getSessionIndex()
      if (!sessionIndex) return []

      const activeSessionPath = deps.getSessionState()?.sessionFile ?? null
      const runs = deps.getRuns?.() ?? []
      const sessions = new Map<string, SessionListItem>()
      for (const scope of projectWorkspaceScopes(workspacePath, runs)) {
        await sessionIndex.refreshSessions(activeSessionPath, scope)
        for (const session of sessionIndex.listSessions(
          { ...options, workspacePath: scope },
          activeSessionPath,
          scope
        )) {
          sessions.set(session.path, session)
        }
      }
      return enrichSessionProjects(
        [...sessions.values()],
        enrichProjectWorkspaces(sessionIndex.listWorkspaces(), runs),
        runs
      )
    }
  )

  deps.ipcMain.handle(
    IPC.GET_SESSION_MESSAGES,
    async (_event, raw: unknown): Promise<SessionHistoryPage> => {
      const { path: sessionPath, limit, beforeEntryId } = sessionMessagesRequestSchema.parse(raw)
      return (
        (await deps
          .getSessionIndex()
          ?.getSessionMessages(sessionPath, { limit, beforeEntryId })) ?? {
          messages: [],
          hasMoreBefore: false,
          nextBeforeEntryId: null,
          limit: limit ?? 0,
        }
      )
    }
  )

  deps.ipcMain.handle(
    IPC.GET_SESSION_TREE,
    async (_event, raw: unknown): Promise<SessionTreeResponse> => {
      const { path: sessionPath } = sessionTreeRequestSchema.parse(raw)
      return (
        deps.getSessionIndex()?.getSessionTree(sessionPath) ?? {
          sessionPath,
          branches: [],
          forkPoints: [],
          activeLeafId: null,
        }
      )
    }
  )

  deps.ipcMain.handle(IPC.RESOLVE_SUB_SESSION_PATH, async (_event, raw: unknown) => {
    const { cwd, taskId } = resolveSubSessionPathSchema.parse(raw)
    const artifactsDir = path.join(cwd, '.pi', 'artifacts')
    return resolveSubSessionPath(artifactsDir, taskId)
  })

  deps.ipcMain.handle(IPC.READ_TASK_SESSION_HISTORY, async (_event, raw: unknown) => {
    const { cwd } = readTaskSessionHistorySchema.parse(raw)
    return readTaskSessionHistory(cwd)
  })

  deps.ipcMain.handle(IPC.RESOLVE_MOST_RECENT_SUB_SESSION_PATH, async (_event, raw: unknown) => {
    const { cwd } = readTaskSessionHistorySchema.parse(raw)
    return resolveMostRecentSubSessionPath(path.join(cwd, '.pi', 'artifacts'))
  })

  deps.ipcMain.handle(IPC.OPEN_SESSION, async (_event, raw: unknown) => {
    const { path: sessionPath } = openSessionSchema.parse(raw)
    const cwd =
      deps.getSessionIndex()?.getSessionWorkspace(sessionPath) ?? deps.getSessionState()?.cwd
    if (!cwd) return
    await deps.startSession(cwd, { sessionFile: sessionPath })
  })

  deps.ipcMain.handle(IPC.NEW_SESSION, async (_event, raw: unknown) => {
    const { cwd, mode, baseBranch } = newSessionSchema.parse(raw)
    const workspacePath =
      cwd ?? deps.getSessionState()?.cwd ?? deps.getSessionIndex()?.getLastWorkspace()
    if (!workspacePath) return

    if (mode === 'worktree') {
      const threadId = crypto.randomUUID()
      const wtPath = generateWorktreePath(workspacePath, threadId)
      const branch = baseBranch ?? (await getCurrentBranch(workspacePath))
      try {
        await createWorktree({
          repoPath: workspacePath,
          baseBranch: branch,
          worktreePath: wtPath,
        })
      } catch (err) {
        console.error('[worktree] creation failed:', err)
        throw err
      }
      await deps.startSession(wtPath, { worktreePath: wtPath, rootCwd: workspacePath })
    } else {
      await deps.startSession(workspacePath)
    }
  })

  deps.ipcMain.handle(IPC.SET_SESSION_NAME, (_event, raw: unknown) => {
    if (!deps.getSessionState()) return
    const { name } = setSessionNameSchema.parse(raw)
    deps.sendSidecar({ type: 'set_session_name', name })
  })

  deps.ipcMain.handle(IPC.FORK_SESSION, async (_event, raw: unknown) => {
    if (!deps.getSessionState()) return
    const { entryId } = forkSessionSchema.parse(raw)
    const response = await deps.requestSidecar<Extract<SidecarMessage, { type: 'session_ready' }>>({
      type: 'fork_session',
      requestId: deps.createRequestId(),
      entryId,
    })
    const ready = deps.normalizeSessionReady(response.payload as SessionReady)
    deps.applySessionValues(ready)
    await deps.refreshSessionIndex()
  })

  deps.ipcMain.handle(IPC.COMPACT_SESSION, async (_event, raw: unknown) => {
    if (!deps.getSessionState()) return
    const { customInstructions } = compactSessionSchema.parse(raw)
    await deps
      .requestSidecar<
        | Extract<SidecarMessage, { type: 'compaction_end' }>
        | Extract<SidecarMessage, { type: 'error' }>
      >({
        type: 'compact',
        requestId: deps.createRequestId(),
        ...(customInstructions ? { customInstructions } : {}),
      })
      .catch((err) => {
        // The Pi SDK emits `compaction_end` (success or with errorMessage)
        // as a session event, so the renderer already sees the outcome.
        // We swallow the request error here to avoid a noisy toast.
        if (err && typeof err === 'object' && 'message' in err) return
        throw err
      })
  })

  deps.ipcMain.handle(IPC.RELOAD_SESSION, async () => {
    if (!deps.getSessionState()) return
    await deps.requestSidecar<
      | Extract<SidecarMessage, { type: 'session_event' }>
      | Extract<SidecarMessage, { type: 'error' }>
    >({
      type: 'reload_session',
      requestId: deps.createRequestId(),
    })
  })

  deps.ipcMain.handle(IPC.GET_SESSION_INFO, async (): Promise<SessionInfo | null> => {
    if (!deps.getSessionState()) return null
    const response = await deps.requestSidecar<
      Extract<SidecarMessage, { type: 'session_info_result' }>
    >({
      type: 'get_session_info',
      requestId: deps.createRequestId(),
    })
    return sessionInfoSchema.parse(response.info)
  })

  deps.ipcMain.handle(IPC.COPY_LAST_ASSISTANT_TEXT, async () => {
    if (!deps.getSessionState()) return
    const response = await deps.requestSidecar<
      Extract<SidecarMessage, { type: 'last_assistant_text_result' }>
    >({
      type: 'copy_last_assistant_text',
      requestId: deps.createRequestId(),
    })
    if (response.text) {
      const { clipboard } = await import('electron')
      clipboard.writeText(response.text)
    }
    return response.text
  })
}
