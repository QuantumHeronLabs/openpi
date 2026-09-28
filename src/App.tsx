/**
 * App.tsx — root shell, SolidJS version.
 *
 * React migration notes:
 *   - useState  → createSignal (accessed directly; signals are created once)
 *   - useEffect → onMount + createEffect
 *   - useCallback → plain async/sync functions (no deps, components don't re-execute)
 *   - Early return pattern → <Show when={session.ready}> control flow
 *   - className  → class in SolidJS JSX
 */
import { PanelLeftOpen } from 'lucide-solid'
import {
  createEffect,
  createMemo,
  createSignal,
  lazy,
  onCleanup,
  onMount,
  Show,
  Suspense,
} from 'solid-js'
import { ConfirmDialog } from './components/ConfirmDialog'
import { ExtensionUiOverlay } from './components/ExtensionUiOverlay'
import { RefsPickerPanel } from './components/git/RefsPickerPanel'
import { ResizeHandle } from './components/ResizeHandle'
import { SignalAtmosphere } from './components/SignalAtmosphere'
import { ThreadSidebar } from './components/sidebar/ThreadSidebar'
import { ToolShimmerPane } from './components/ToolShimmerPane'
import { TopBar } from './components/TopBar'
import { Welcome } from './components/Welcome'
import { AppOverlays } from './components/workbench/AppOverlays'
import { ConversationWorkspace } from './components/workbench/ConversationWorkspace'
import { GitSidePanel } from './components/workbench/GitSidePanel'
import { RightPanel } from './components/workbench/RightPanel'
import { useAgentReviewChanges } from './hooks/useAgentReviewChanges'
import { useAppArchive } from './hooks/useAppArchive'
import { useAppFileManager } from './hooks/useAppFileManager'
import { useAppKeybindings } from './hooks/useAppKeybindings'
import { useAppPrefs } from './hooks/useAppPrefs'
import { useNavigatorLayout } from './hooks/useNavigatorLayout'
import { useOpenPiSession } from './hooks/useOpenPiSession'
import { useWorkbenchLayout } from './hooks/useWorkbenchLayout'
import { migrateLegacyThemeId } from './lib/appThemes'
import type { CompanionViews } from './lib/companionView'
import { DEFAULT_DISPLAY_PREFERENCES, type DisplayPreferences } from './lib/displayPreferences'
import type { ImprovementSnapshot } from './lib/improvement'
import type { AppInfo, ConnectionState, GitSyncAction, SessionListItem } from './lib/ipc'
import type { KeybindingOverrides } from './lib/keybindings'
import { threadLabel } from './lib/threadTree'

const Homescreen = lazy(() =>
  import('./components/Homescreen').then((module) => ({ default: module.Homescreen }))
)
const TerminalPanel = lazy(() =>
  import('./components/terminal/TerminalPanel').then((module) => ({
    default: module.TerminalPanel,
  }))
)

export default function App() {
  const session = useOpenPiSession()
  const agentReview = useAgentReviewChanges()

  const [customizationsOpen, setCustomizationsOpen] = createSignal(false)
  const [customizationsInitialTab, setCustomizationsInitialTab] = createSignal<
    import('./components/customizations/CustomizationsModal').ActiveTab | undefined
  >(undefined)
  const [terminalOpen, setTerminalOpen] = createSignal(false)
  const [terminalLoaded, setTerminalLoaded] = createSignal(false)
  const setTerminalVisible = (next: boolean | ((previous: boolean) => boolean)): boolean => {
    const resolved = typeof next === 'function' ? next(terminalOpen()) : next
    if (resolved) setTerminalLoaded(true)
    setTerminalOpen(resolved)
    return resolved
  }
  const [newTerminalRequest, setNewTerminalRequest] = createSignal(0)
  const [gitPanelOpen, _setGitPanelOpen] = createSignal(false)
  const [rightPanelOpen, setRightPanelOpenState] = createSignal(
    localStorage.getItem('openpi.rightPanel') !== 'closed'
  )
  const [scrollToMessageId, _setScrollToMessageId] = createSignal<string | null>(null)
  const [homescreenOpen, setHomescreenOpen] = createSignal(false)
  const [companions, setCompanions] = createSignal<CompanionViews>({})
  const [connectionStates, setConnectionStates] = createSignal<Record<string, ConnectionState>>({})
  const [improvement, setImprovement] = createSignal<ImprovementSnapshot>({
    controlSessionPath: null,
    findings: [],
    cycles: [],
    discovery: [],
    research: [],
    settings: [],
    pendingCount: 0,
    activeCount: 0,
    queuedDiscoveryCount: 0,
  })

  createEffect(() => {
    const actionable = session.sessions.some(
      (item) => item.runStatus === 'blocked' || item.runStatus === 'review'
    )
    if (!session.activeThreadId && actionable) setHomescreenOpen(true)
  })

  onMount(() => {
    void window.openpi
      .getSettings()
      .then((settings) => {
        const global = { ...((settings.global as Record<string, unknown>) ?? {}) }
        const theme = global.theme
        if (typeof theme !== 'string') return
        const migrated = migrateLegacyThemeId(theme)
        if (migrated === theme) return
        global.theme = migrated
        return window.openpi.saveSettings('global', global)
      })
      .catch(() => undefined)
    void window.openpi.connections
      .list()
      .then((connections) => {
        setConnectionStates(
          Object.fromEntries(
            connections.map((connection) => [
              connection.id,
              {
                connectionId: connection.id,
                status: connection.status,
                latencyMs: connection.latencyMs,
                error: connection.lastError,
              },
            ])
          )
        )
      })
      .catch(() => undefined)
    const unlistenConnection = window.openpi.connections.onStatus((state) => {
      setConnectionStates((previous) => ({ ...previous, [state.connectionId]: state }))
    })
    void window.openpi.companion
      .list()
      .then(setCompanions)
      .catch(() => {})
    const unlistenChanged = window.openpi.companion.onChanged(setCompanions)
    const unlistenOpen = window.openpi.companion.onOpen((request) => {
      setRightPanelOpen(true)
      window.dispatchEvent(new CustomEvent('openpi:companion-open', { detail: request }))
    })
    const refreshImprovement = () =>
      void window.openpi.improvement
        .snapshot()
        .then(setImprovement)
        .catch(() => undefined)
    refreshImprovement()
    const unlistenImprovement = window.openpi.improvement.onChanged(refreshImprovement)
    return () => {
      unlistenConnection()
      unlistenChanged()
      unlistenOpen()
      unlistenImprovement()
    }
  })
  // Thread rail. Persisted so it survives a restart — a sidebar that forgets
  // it was open is its own small annoyance. Defaults to shown, because being
  // unable to find your other chats is the problem it exists to solve.
  const [threadSidebarOpen, setThreadSidebarOpen] = createSignal(
    localStorage.getItem('openpi.threadSidebar') !== 'closed'
  )
  const [drawerLayout, setDrawerLayout] = createSignal(
    window.matchMedia('(max-width: 959.99px)').matches
  )
  const setRightPanelOpen = (next: boolean | ((previous: boolean) => boolean)) => {
    const resolved = typeof next === 'function' ? next(rightPanelOpen()) : next
    if (resolved && drawerLayout()) setThreadSidebarOpen(false)
    setRightPanelOpenState(resolved)
    localStorage.setItem('openpi.rightPanel', resolved ? 'open' : 'closed')
  }
  const setThreadSidebar = (open: boolean) => {
    if (open && drawerLayout()) setRightPanelOpenState(false)
    setThreadSidebarOpen(open)
    localStorage.setItem('openpi.threadSidebar', open ? 'open' : 'closed')
  }

  onMount(() => {
    let compact = drawerLayout()
    let rightPanelSuspended = compact && rightPanelOpen()
    let rightPanelBeforeCompact = rightPanelOpen()
    if (compact) setRightPanelOpenState(false)
    const handleResize = () => {
      const nextCompact = window.matchMedia('(max-width: 959.99px)').matches
      setDrawerLayout(nextCompact)
      if (nextCompact && !compact) {
        if (rightPanelOpen()) {
          rightPanelBeforeCompact = true
          rightPanelSuspended = true
          setRightPanelOpenState(false)
        }
        if (threadSidebarOpen() && rightPanelOpen()) setRightPanelOpenState(false)
      } else if (!nextCompact && compact && rightPanelSuspended) {
        setRightPanelOpenState(rightPanelBeforeCompact)
        rightPanelSuspended = false
      }
      compact = nextCompact
    }
    window.addEventListener('resize', handleResize)
    onCleanup(() => window.removeEventListener('resize', handleResize))
  })

  const {
    gitPanelSide,
    isDraggingGit,
    dropSide,
    gitPanelWidth,
    previewWidth,
    setWorkbenchRef,
    startGitDrag,
    resizeGitPanel,
    resizeRightPanel,
    resizePreview,
  } = useWorkbenchLayout()
  const navigatorLayout = useNavigatorLayout()
  const {
    attachedFiles,
    lineComments,
    loadedSkills,
    hiddenModels,
    activeDiff,
    openFiles,
    activeFileIdx,
    diffFiles,
    diffIndex,
    fileSearchOpen,
    fileFindOpen,
    setFileSearchOpen,
    setFileFindOpen,
    setHiddenModels,
    setActiveFileIdx,
    setCommitDiffHash,
    setActiveDiff,
    handleDiffOpen,
    openFile,
    openReviewTab,
    closeFile,

    closeDeletedFilePreviews,
    renameFileInPreviews,
    addAttachedFile,
    removeAttachedFile,
    addLineComment,
    removeLineComment,
    addLoadedSkill,
    removeLoadedSkill,
    handleSend,
    toggleHiddenModel,
    openCommitDiff,
    navigateDiff,
  } = useAppFileManager({
    cwd: () => session.selectedWorkspacePath ?? '',
    input: () => session.input,
    send: (prefix) => void session.send(prefix),
  })
  const [gitPanelTab, setGitPanelTab] = createSignal<'changes'>('changes')

  // ── Homescreen delete ──────────────────────────────────────────────────────
  // Two-step: clicking delete opens a confirm modal with the session title.
  // Confirming moves the session file to the OS trash via the IPC handler.
  // For active .jsonl files the IPC archives first, then trashes.
  const [pendingDelete, setPendingDelete] = createSignal<{ path: string; title: string } | null>(
    null
  )
  const requestDeleteSession = (sessionPath: string) => {
    const target = session.sessions.find((s) => s.path === sessionPath)
    setPendingDelete({
      path: sessionPath,
      title: target?.title || 'Untitled session',
    })
  }
  const confirmDeleteSession = async () => {
    const target = pendingDelete()
    if (!target) return
    setPendingDelete(null)
    const result = await window.openpi.deleteSession(target.path)
    if (result.failed > 0) {
      console.warn(`[delete-session] failed to delete ${target.path}`)
    }
  }
  // ── Git panel → TopBar bridge ──────────────────────────────────────────────
  // The active GitPanel surfaces its branch/upstream labels here so TopBar can
  // display them as clickable chips, and provides a toggleRefs callback so
  // clicking the branch chip in TopBar opens the refs picker in GitPanel.
  const [gitSyncLabel, setGitSyncLabel] = createSignal<string>('')
  let toggleRefsRef: (() => void) | undefined
  const [_gitSyncAction, setGitSyncAction] = createSignal<GitSyncAction | null>(null)
  const [_gitSyncMessage, setGitSyncMessage] = createSignal<string | null>(null)
  const [commandPaletteOpen, setCommandPaletteOpen] = createSignal(false)
  const [connectProviderOpen, setConnectProviderOpen] = createSignal(false)
  const [manageModelsOpen, setManageModelsOpen] = createSignal(false)
  const archive = useAppArchive()
  const [displayPreferences, setDisplayPreferences] = createSignal<DisplayPreferences>({
    ...DEFAULT_DISPLAY_PREFERENCES,
  })
  const [customKeybindings, setCustomKeybindings] = createSignal<KeybindingOverrides>({})
  // Rename trigger — TopBar sets this when it mounts so App can call it from a keybinding
  let triggerRename: (() => void) | undefined
  const keybindings = useAppKeybindings({
    customKeybindings,
    setCommandPaletteOpen,
    setTerminalOpen: setTerminalVisible,
    setNewTerminalRequest,
    setRightPanelOpen,
    setThreadSidebarOpen: (next) => setThreadSidebar(next(threadSidebarOpen())),
    setFileSearchOpen,
    setFileFindOpen,
    setCustomizationsOpen,
    openFiles,
    activeFileIdx,
    closeFile,
    triggerRename,
    isStreaming: () => session.isStreaming,
    createNewSession: () => session.createNewSession(),
    openWorkspace: () => session.openWorkspace(),
  })
  const [appInfo, setAppInfo] = createSignal<AppInfo | null>(null)
  const appPrefs = useAppPrefs({ setAppInfo, setDisplayPreferences, setCustomKeybindings })
  const appName = createMemo(() => appInfo()?.name ?? 'OpenPi')
  const activeCompanion = createMemo(() =>
    Object.values(companions()).find((view) => view.projectPath === session.selectedWorkspacePath)
  )
  const selectedConnection = createMemo(() => {
    const workspace = session.workspaces.find((item) => item.path === session.selectedWorkspacePath)
    if (workspace?.location?.kind !== 'ssh' || !workspace.connectionLabel) return null
    const executionMode: 'ssh-workspace' | 'persistent-runner' =
      workspace.executionMode === 'ssh-workspace' ? 'ssh-workspace' : 'persistent-runner'
    const state = connectionStates()[workspace.location.connectionId]
    return {
      label: workspace.connectionLabel,
      status: state?.status ?? workspace.connectionStatus ?? 'disconnected',
      latencyMs: state?.latencyMs ?? null,
      executionMode,
    }
  })
  const appVersionLabel = createMemo(() => {
    const info = appInfo()
    if (!info) return null
    return `v${info.version}${info.releaseChannel ? ` · ${info.releaseChannel}` : ''}`
  })

  // ── Workbench context bridge — report visible file to main ──────────
  createEffect(() => {
    const files = openFiles()
    const idx = activeFileIdx()
    const relPath = files[idx]
    const cwd = session.selectedWorkspacePath
    if (relPath && relPath.length > 0 && cwd) {
      const absPath = `${cwd}/${relPath}`
      window.openpi.workbenchContext.update({
        visibleFile: relPath,
        visibleFileAbs: absPath,
        terminalOutput: null,
      })
    } else {
      window.openpi.workbenchContext.update({
        visibleFile: null,
        visibleFileAbs: null,
        terminalOutput: null,
      })
    }
  })

  onMount(() => {
    // Load persisted prefs
    archive.loadPersistedPrefs()
    window.openpi
      .getPref('hidden_models')
      .then((v) => {
        if (v) {
          try {
            setHiddenModels(new Set(JSON.parse(v) as string[]))
          } catch {
            /* ignore */
          }
        }
      })
      .catch(() => {})

    const removePrefs = appPrefs.setupOnMount()
    const removeKeydown = keybindings.setupKeydownHandler()
    const removeFileFindShortcut = window.openpi.onFileFindShortcut(() => {
      setFileFindOpen(false)
      queueMicrotask(() => setFileFindOpen(true))
    })

    // Allow slash commands (e.g. /resume) to open the homescreen
    // overlay without threading a new prop through the entire tree.
    const openHomescreenViaEvent = () => setHomescreenOpen(true)
    document.addEventListener('openpi:open-homescreen', openHomescreenViaEvent)

    // Allow slash commands (e.g. /settings) to open the customizations
    // modal directly to a specific tab. The event detail carries the
    // tab key (e.g. "settings", "extensions", "themes").
    const openCustomizationsViaEvent = (event: Event) => {
      const tab = (event as CustomEvent<{ tab?: string }>).detail?.tab
      if (tab === 'settings' || tab === 'general' || tab === 'keybindings') {
        setCustomizationsInitialTab(tab)
      } else {
        setCustomizationsInitialTab(undefined)
      }
      setCustomizationsOpen(true)
    }
    document.addEventListener('openpi:open-customizations', openCustomizationsViaEvent)
    const archiveSessionViaEvent = (event: Event) => {
      const detail = (event as CustomEvent<{ path?: string; label?: string }>).detail
      if (detail?.path) archive.handleArchiveGroup(detail.label ?? 'chat', [detail.path])
    }
    document.addEventListener('openpi:archive-session', archiveSessionViaEvent)

    return () => {
      removePrefs()
      removeKeydown()
      removeFileFindShortcut?.()
      document.removeEventListener('openpi:open-homescreen', openHomescreenViaEvent)
      document.removeEventListener('openpi:open-customizations', openCustomizationsViaEvent)
      document.removeEventListener('openpi:archive-session', archiveSessionViaEvent)
    }
  })

  // ── Archive / pin helpers ─────────────────────────────────────────────────

  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <Show
      when={session.ready}
      fallback={
        <Welcome
          appName={appName()}
          appVersionLabel={appVersionLabel()}
          onOpen={session.openWorkspace}
          error={session.error}
        />
      }
    >
      {(getReady) => {
        // getReady() is called once — NOT reactive on its own. Wrap every derived
        // value in createMemo so they recompute when session.ready changes (e.g.
        // after picking a new workspace or resuming a different session).
        const cwd = createMemo(() => getReady().cwd)
        const workspaceName = createMemo(() => cwd().split('/').pop() ?? cwd())
        const activeSessionPath = createMemo(() => getReady().sessionFile)
        const displayName = createMemo(() => {
          if (session.sessionName) return session.sessionName
          const activePath = activeSessionPath()
          const indexed = session.allSessions.find((item) => item.path === activePath)
          if (indexed) return threadLabel(indexed)
          return activePath
            ? (activePath.split('/').pop()?.replace('.jsonl', '') ?? 'session')
            : 'new session'
        })
        const promptHistory = createMemo(() =>
          session.messages
            .filter((message) => message.role === 'user' && message.text.trim().length > 0)
            .map((message) => message.text)
            .reverse()
        )
        const remotePreemptedByLocal = createMemo(
          () =>
            session.localActivityAt > 0 && session.remoteSessionUpdatedAt <= session.localActivityAt
        )
        const showingRemoteSession = createMemo(() =>
          Boolean(
            !session.isStreaming &&
              !remotePreemptedByLocal() &&
              session.remoteSessionStatus?.sessionFile &&
              session.remoteSessionMessages.length > 0
          )
        )
        const conversationMessages = createMemo(() =>
          showingRemoteSession() ? session.remoteSessionMessages : session.messages
        )
        const conversationStreaming = createMemo(
          () =>
            session.isStreaming ||
            (!remotePreemptedByLocal() && session.remoteSessionStatus?.status === 'running')
        )
        const showRemoteSessionBar = createMemo(() =>
          Boolean(
            !remotePreemptedByLocal() &&
              (session.remoteSessionStatus?.status === 'running' || showingRemoteSession())
          )
        )

        const [showGitHistory, setShowGitHistory] = createSignal(false)
        const openGitHistory = () => setShowGitHistory(true)

        const visibleModels = () =>
          session.models.filter((m) => !hiddenModels().has(`${m.provider}/${m.id}`))

        return (
          <div class={`app-shell${conversationStreaming() ? ' agent-streaming' : ''}`}>
            <SignalAtmosphere />
            {/* RefsPickerPanel: always mounted so TopBar branch click works
                even when the git panel is closed */}
            <RefsPickerPanel
              cwd={cwd()}
              registerToggle={(fn) => {
                toggleRefsRef = fn
              }}
            />
            <TopBar
              workspaceName={workspaceName()}
              companion={activeCompanion()}
              connection={selectedConnection()}
              gitBranch={session.gitBranch}
              gitStats={session.gitStats}
              gitUpstream={gitSyncLabel() || null}
              gitChangeCount={
                session.gitStats
                  ? (session.gitStats.changed ?? 0) + (session.gitStats.untracked ?? 0) || null
                  : null
              }
              onBranchClick={() => toggleRefsRef?.()}
              sessionName={displayName()}
              isStreaming={conversationStreaming()}
              onRenameSession={session.setSessionName}
              onOpenWorkspace={session.openWorkspace}
              onOpenSettings={() => {
                setCustomizationsInitialTab(undefined)
                setCustomizationsOpen(true)
              }}
              onManageLaunchers={() => {
                setCustomizationsInitialTab('launchers')
                setCustomizationsOpen(true)
              }}
              onLauncherError={session.setError}
              startRenameRef={(fn) => {
                triggerRename = fn
              }}
              models={session.models}
              currentModel={session.currentModel}
              onSelectModel={session.selectModel}
              // ── Session tabs ──
              sessions={session.sessions}
              activeSessionPath={activeSessionPath()}
              onSelectSession={(path: string) =>
                void session.openExistingSession({ path } as SessionListItem)
              }
              onNewSession={() => void session.createNewSession()}
              onToggleHomescreen={() => setHomescreenOpen((v) => !v)}
            />

            <div class="workbench" ref={setWorkbenchRef}>
              {/* ── Homescreen (full-width overlay) ── */}
              <Show when={homescreenOpen()}>
                <Suspense>
                  <Homescreen
                    sessions={session.sessions}
                    workspaces={session.workspaces}
                    selectedWorkspacePath={session.selectedWorkspacePath}
                    activeSessionPath={activeSessionPath()}
                    onSelectSession={(path: string) =>
                      void session.openExistingSession({ path } as SessionListItem)
                    }
                    onNewSession={() => void session.createNewSession()}
                    onSelectWorkspace={(path: string) => void session.selectWorkspace(path)}
                    onOpenWorkspace={() => void session.openWorkspace()}
                    onDeleteSession={requestDeleteSession}
                    onClose={() => setHomescreenOpen(false)}
                  />
                </Suspense>
              </Show>

              {/* ── Normal workspace (hidden when homescreen is open) ── */}
              <Show when={!homescreenOpen()}>
                {/* Drop zones — shown while git panel is being dragged */}
                <Show when={isDraggingGit()}>
                  <div
                    class={`panel-drop-zone panel-drop-zone--left${dropSide() === 'left' ? ' is-over' : ''}`}
                  >
                    <span class="panel-drop-zone-hint">← Left of main</span>
                  </div>
                  <div
                    class={`panel-drop-zone panel-drop-zone--right${dropSide() === 'right' ? ' is-over' : ''}`}
                  >
                    <span class="panel-drop-zone-hint">Right of main →</span>
                  </div>
                </Show>

                {/* The navigator stays available while browsing projects and chats.
                    The inspector alone uses a dimming layer when it is a drawer. */}
                <div class={`workbench-main${rightPanelOpen() ? ' has-right-panel' : ''}`}>
                  {/* Thread rail — Projects → Chats, left of everything else. */}
                  <Show
                    when={threadSidebarOpen()}
                    fallback={
                      <div class="thread-sidebar-reopen">
                        <button
                          type="button"
                          class="thread-sidebar-icon-btn"
                          title="Show projects and chats"
                          aria-label="Show projects and chats"
                          onClick={() => setThreadSidebar(true)}
                        >
                          <PanelLeftOpen size={14} />
                        </button>
                      </div>
                    }
                  >
                    <ThreadSidebar
                      sessions={session.allSessions}
                      workspaces={session.workspaces}
                      selectedWorkspacePath={session.selectedWorkspacePath}
                      activeSessionPath={activeSessionPath()}
                      runningSessionPaths={session.runningSessionPaths}
                      connectionStates={Object.fromEntries(
                        Object.entries(connectionStates()).map(([id, state]) => [id, state.status])
                      )}
                      width={navigatorLayout.width()}
                      onSelectSession={(path: string) =>
                        void session.openExistingSession({ path } as SessionListItem)
                      }
                      pinnedSessionPaths={archive.pinnedSessions()}
                      onNewSession={() => void session.createNewSession()}
                      onSelectWorkspace={(path: string) => void session.selectWorkspace(path)}
                      onOpenWorkspace={() => void session.openWorkspace()}
                      onCollapse={() => setThreadSidebar(false)}
                      companions={companions()}
                      onShowSiege={() => void window.openpi.companion.showSiege()}
                      archivedSessions={archive.archivedSessions()}
                      showArchived={archive.showArchived()}
                      onToggleArchived={archive.handleToggleArchived}
                      onArchiveProject={(label, paths) => archive.handleArchiveGroup(label, paths)}
                      onTogglePinSession={archive.togglePinSession}
                      onRenameSession={(path) => {
                        void session
                          .openExistingSession({ path } as SessionListItem)
                          .then(() => queueMicrotask(() => triggerRename?.()))
                      }}
                      onRestoreArchived={(archivedPath, originalPath) => {
                        void archive
                          .handleUnarchiveSession(archivedPath)
                          .then(() =>
                            session.openExistingSession({ path: originalPath } as SessionListItem)
                          )
                      }}
                      improvement={improvement()}
                      onOpenImprovement={() => {
                        setRightPanelOpen(true)
                        window.dispatchEvent(new Event('openpi:improvement-open'))
                        void window.openpi.improvement.openControlRoom()
                      }}
                    />
                    <hr
                      class="navigator-resize-handle"
                      aria-label="Resize project navigator"
                      aria-orientation="vertical"
                      aria-valuemin={264}
                      aria-valuemax={380}
                      aria-valuenow={navigatorLayout.width()}
                      tabIndex={0}
                      onPointerDown={navigatorLayout.startResize}
                      onKeyDown={(event) => {
                        if (event.key === 'ArrowLeft') navigatorLayout.resizeBy(-8)
                        if (event.key === 'ArrowRight') navigatorLayout.resizeBy(8)
                      }}
                    />
                  </Show>

                  <Show when={rightPanelOpen()}>
                    <button
                      type="button"
                      class="workbench-drawer-scrim"
                      style={{ left: `${threadSidebarOpen() ? navigatorLayout.width() : 32}px` }}
                      aria-label="Close inspector"
                      onClick={() => setRightPanelOpen(false)}
                    />
                  </Show>

                  <GitSidePanel
                    visible={gitPanelOpen() && gitPanelSide() === 'left'}
                    side="left"
                    cwd={cwd()}
                    width={gitPanelWidth()}
                    activeTab={gitPanelTab()}
                    onActiveTabChange={setGitPanelTab}
                    onDragStart={startGitDrag}
                    onResize={resizeGitPanel}
                    onRequestFileSearch={() => setFileSearchOpen(true)}
                    onDiffOpen={handleDiffOpen}
                    onCommitFileClick={openCommitDiff}
                    onFileClick={openFile}
                    onSyncLabelChange={setGitSyncLabel}
                    onSyncActionChange={setGitSyncAction}
                    onSyncMessageChange={setGitSyncMessage}
                    onOpenHistory={openGitHistory}
                  />

                  <ConversationWorkspace
                    session={session}
                    agentReview={agentReview}
                    cwd={cwd()}
                    workspaceName={workspaceName()}
                    activeSessionPath={activeSessionPath()}
                    messages={conversationMessages()}
                    isStreaming={conversationStreaming()}
                    displayPreferences={displayPreferences()}
                    scrollToMessageId={scrollToMessageId()}
                    showRemoteSessionBar={showRemoteSessionBar()}
                    promptHistory={promptHistory()}
                    attachedFiles={attachedFiles()}
                    lineComments={lineComments()}
                    loadedSkills={loadedSkills()}
                    visibleModels={visibleModels()}
                    openFiles={openFiles()}
                    activeFileIdx={activeFileIdx()}
                    previewWidth={previewWidth()}
                    activeDiff={activeDiff()}
                    diffFiles={diffFiles()}
                    diffIndex={diffIndex()}
                    fileSearchOpen={fileSearchOpen()}
                    fileFindOpen={fileFindOpen()}
                    showGitHistory={showGitHistory()}
                    onShowGitHistoryChange={setShowGitHistory}
                    onOpenFile={openFile}
                    onOpenReviewTab={openReviewTab}
                    onAddAttachedFile={addAttachedFile}
                    onRemoveAttachedFile={removeAttachedFile}
                    onAddLineComment={addLineComment}
                    onRemoveLineComment={removeLineComment}
                    onAddSkill={addLoadedSkill}
                    onRemoveSkill={removeLoadedSkill}
                    onConnectProvider={() => setConnectProviderOpen(true)}
                    onManageModels={() => setManageModelsOpen(true)}
                    onSend={() => void handleSend()}
                    onResizePreview={resizePreview}
                    onSelectFile={setActiveFileIdx}
                    onCloseFile={closeFile}
                    onNavigateDiff={(index) => void navigateDiff(index)}
                    onCloseDiff={() => {
                      setActiveDiff(null)
                      setCommitDiffHash(null)
                    }}
                    onRequestFileSearch={() => setFileSearchOpen(true)}
                    onFindOpened={() => setFileFindOpen(false)}
                  />

                  <Show when={rightPanelOpen()}>
                    <ResizeHandle direction="horizontal" onResize={resizeRightPanel} />
                    <RightPanel
                      visible
                      cwd={cwd()}
                      width={gitPanelWidth()}
                      onResize={resizeRightPanel}
                      changeCount={
                        session.gitStats
                          ? (session.gitStats.changed ?? 0) + (session.gitStats.untracked ?? 0) ||
                            null
                          : null
                      }
                      onDiffOpen={handleDiffOpen}
                      onCommitFileClick={openCommitDiff}
                      onFileClick={openFile}
                      onFileDeleted={closeDeletedFilePreviews}
                      onFileRenamed={renameFileInPreviews}
                      onSyncLabelChange={setGitSyncLabel}
                      onSyncActionChange={setGitSyncAction}
                      onSyncMessageChange={setGitSyncMessage}
                      onOpenHistory={openGitHistory}
                      messages={conversationMessages()}
                      sessionPath={activeSessionPath()}
                      companions={companions()}
                    />
                  </Show>
                </div>

                <Show when={terminalLoaded()}>
                  <Suspense>
                    <TerminalPanel
                      cwd={cwd()}
                      isOpen={terminalOpen()}
                      newTerminalRequest={newTerminalRequest()}
                      onClose={() => setTerminalVisible(false)}
                    />
                  </Suspense>
                </Show>
              </Show>
            </div>

            <ToolShimmerPane />
            <AppOverlays
              cwd={cwd()}
              fileSearchOpen={fileSearchOpen()}
              commandPaletteOpen={commandPaletteOpen()}
              customizationsOpen={customizationsOpen()}
              customizationsInitialTab={customizationsInitialTab()}
              connectProviderOpen={connectProviderOpen()}
              manageModelsOpen={manageModelsOpen()}
              archivePending={archive.archivePending()}
              archiveBusy={archive.archiveBusy()}
              archiveError={archive.archiveError()}
              commands={keybindings.paletteCommands()}
              sessions={session.sessions}
              appName={appName()}
              appVersionLabel={appVersionLabel()}
              models={session.models}
              currentModel={session.currentModel}
              hiddenModels={hiddenModels()}
              onCloseFileSearch={() => setFileSearchOpen(false)}
              onOpenFile={openFile}
              onCloseCommandPalette={() => setCommandPaletteOpen(false)}
              onOpenSession={session.openExistingSession}
              onCloseCustomizations={() => {
                setCustomizationsOpen(false)
                setCustomizationsInitialTab(undefined)
              }}
              onSelectModel={session.selectModel}
              onError={session.setError}
              onCloseConnectProvider={() => setConnectProviderOpen(false)}
              onProviderConnected={() => session.refreshModels()}
              onArchiveConfirm={(skipNext) => void archive.handleArchiveConfirm(skipNext)}
              onArchiveCancel={archive.closeArchiveDialog}
              onToggleHiddenModel={toggleHiddenModel}
              onCloseManageModels={() => setManageModelsOpen(false)}
              onConnectProviderFromModels={() => {
                setManageModelsOpen(false)
                setConnectProviderOpen(true)
              }}
            />
            <ExtensionUiOverlay />
            <ConfirmDialog
              open={pendingDelete() !== null}
              title="Delete session?"
              message={`This will move "${pendingDelete()?.title ?? ''}" to the OS trash. You can restore it from there if needed.`}
              confirmLabel="Delete"
              onConfirm={() => void confirmDeleteSession()}
              onCancel={() => setPendingDelete(null)}
            />
          </div>
        )
      }}
    </Show>
  )
}
