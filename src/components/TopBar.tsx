/**
 * TopBar — SolidJS version.
 * Three-zone header: homescreen + new session · session tabs · workspace + git + settings.
 */
import { GitBranch, Globe2, House, MonitorCog, Plus } from 'lucide-solid'
import { createSignal, Show } from 'solid-js'
import type { CompanionProjectView } from '../lib/companionView'
import type { ModelInfo, SessionListItem } from '../lib/ipc'
import { isMacPlatform } from '../lib/shortcutFormat'
import { SessionProgressDot } from './conversation/SessionProgressDot'
import { LauncherMenu } from './LauncherMenu'
import { PulseBadge } from './pulse/PulseBadge'
import { SignalMark } from './SignalMark'

interface Props {
  workspaceName: string
  companion?: CompanionProjectView
  connection?: {
    label: string
    status: 'disconnected' | 'connecting' | 'connected' | 'reconnecting' | 'error'
    latencyMs: number | null
    executionMode: 'ssh-workspace' | 'persistent-runner'
  } | null
  gitBranch: string | null
  gitStats?: { added: number; removed: number; untracked: number; changed?: number } | null
  gitUpstream?: string | null
  gitChangeCount?: number | null
  onBranchClick?: () => void
  sessionName: string
  isStreaming: boolean
  onRenameSession: (name: string) => void
  onOpenWorkspace: () => void
  onOpenSettings: () => void
  onManageLaunchers: () => void
  onLauncherError: (message: string) => void
  startRenameRef?: (fn: () => void) => void
  models?: ModelInfo[]
  currentModel?: ModelInfo | null
  onSelectModel?: (model: ModelInfo) => void
  // ── Session tabs ─────────────────────────────────────────────────
  sessions: SessionListItem[]
  activeSessionPath: string | null
  onSelectSession: (path: string) => void
  onNewSession: () => void
  onToggleHomescreen: () => void
}

export function TopBar(props: Props) {
  const [editing, setEditing] = createSignal(false)
  const [draft, setDraft] = createSignal('')
  let inputRef!: HTMLInputElement

  const startEdit = () => {
    setDraft(props.sessionName)
    setEditing(true)
    setTimeout(() => inputRef?.select(), 0)
  }

  props.startRenameRef?.(startEdit)

  const commitEdit = () => {
    const trimmed = draft().trim()
    if (trimmed && trimmed !== props.sessionName) props.onRenameSession(trimmed)
    setEditing(false)
  }

  return (
    <header class="topbar drag">
      {/* ── Left zone: homescreen + new session ── */}
      <div class="topbar-left-zone">
        <SignalMark class="topbar-mark" decorative />
        <div class="topbar-left-buttons">
          <button
            type="button"
            class="topbar-icon-btn no-drag"
            onClick={props.onToggleHomescreen}
            title="Show homescreen"
            aria-label="Show homescreen"
          >
            <House size={16} />
          </button>
          <button
            type="button"
            class="topbar-icon-btn no-drag"
            onClick={props.onNewSession}
            title={`New thread (${isMacPlatform() ? '⌘N' : 'Ctrl+N'})`}
            aria-label="New thread"
          >
            <Plus size={16} />
          </button>
        </div>
      </div>

      {/* ── Center zone: session tabs + workspace + git ── */}
      <div class="topbar-center no-drag">
        <div class="topbar-active-thread">
          <Show
            when={!editing()}
            fallback={
              <input
                ref={(el) => {
                  inputRef = el
                }}
                class="topbar-name-input"
                value={draft()}
                onInput={(e) => setDraft(e.currentTarget.value)}
                onBlur={commitEdit}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') commitEdit()
                  if (e.key === 'Escape') setEditing(false)
                }}
              />
            }
          >
            <button
              type="button"
              class="topbar-active-thread-button"
              onDblClick={startEdit}
              title="Double-click to rename active thread"
            >
              {props.sessionName || 'Active thread'}
            </button>
          </Show>
        </div>

        <span class="topbar-sep">in</span>

        <button
          type="button"
          class="topbar-project-identity no-drag"
          onClick={props.onOpenWorkspace}
          title="Change workspace"
        >
          <PulseBadge view={props.companion} />
          <span class="topbar-project-copy">
            <strong>{props.workspaceName}</strong>
            <Show when={props.connection}>
              {(connection) => (
                <span
                  class="topbar-project-detail"
                  title={`SSH ${connection().status} · ${connection().executionMode}`}
                >
                  <Globe2 size={11} />
                  {connection().executionMode === 'ssh-workspace'
                    ? 'Local models'
                    : 'Remote runner'}
                  <span class={`connection-status-dot is-${connection().status}`} />
                  <Show when={connection().latencyMs !== null}>
                    <small>{connection().latencyMs}ms</small>
                  </Show>
                </span>
              )}
            </Show>
          </span>
        </button>

        <Show when={props.gitBranch}>
          {(getBranch) => (
            <>
              <button
                type="button"
                class="topbar-branch no-drag"
                onClick={props.onBranchClick}
                title={props.onBranchClick ? 'Switch branch' : undefined}
              >
                <GitBranch size={11} class="topbar-branch-icon" />
                {getBranch()}
                <Show
                  when={
                    props.gitStats &&
                    (props.gitStats.added > 0 ||
                      props.gitStats.removed > 0 ||
                      props.gitStats.untracked > 0)
                  }
                >
                  <span class="topbar-branch-stats">
                    <Show when={props.gitStats!.added > 0}>
                      <span class="topbar-stat-add">+{props.gitStats!.added}</span>
                    </Show>
                    <Show when={props.gitStats!.removed > 0}>
                      <span class="topbar-stat-rem">-{props.gitStats!.removed}</span>
                    </Show>
                    <Show when={props.gitStats!.untracked > 0}>
                      <span class="topbar-stat-unt">?{props.gitStats!.untracked}</span>
                    </Show>
                  </span>
                </Show>
              </button>
              <Show when={props.gitUpstream}>
                <span class="topbar-upstream-chip">{props.gitUpstream}</span>
              </Show>
              <Show when={props.gitChangeCount && props.gitChangeCount > 0}>
                <span class="topbar-change-count" title="Changed files">
                  {props.gitChangeCount}
                </span>
              </Show>
            </>
          )}
        </Show>

        <Show when={props.isStreaming}>
          <SessionProgressDot status="running" />
        </Show>
      </div>

      {/* ── Right zone: settings ── */}
      <div class="topbar-right-zone">
        <LauncherMenu
          remote={Boolean(props.connection)}
          onManage={props.onManageLaunchers}
          onError={props.onLauncherError}
        />
        <button
          type="button"
          class="topbar-icon-btn no-drag"
          onClick={props.onOpenSettings}
          title="Customize OpenPi"
          aria-label="Customize OpenPi"
        >
          <MonitorCog size={15} />
        </button>
      </div>
    </header>
  )
}
