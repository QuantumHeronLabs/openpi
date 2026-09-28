/**
 * Homescreen — OpenCode desktop v2 style: two-column layout.
 * Left: Projects (workspaces) + Settings/Help. Right: Search + Grouped sessions.
 */
import fuzzysort from 'fuzzysort'
import { FolderOpen, Search, Trash2 } from 'lucide-solid'
import { createMemo, createSignal, For, Show } from 'solid-js'
import type { SessionListItem, WorkspaceInfo } from '../lib/ipc'
import { formatRelativeTime, groupSessions } from '../lib/sessionView'
import { isMacPlatform } from '../lib/shortcutFormat'
import { OperationalInbox } from './OperationalInbox'
import { SignalMark } from './SignalMark'
import { UsageCard } from './usage/UsageCard'

interface Props {
  sessions: SessionListItem[]
  workspaces: WorkspaceInfo[]
  selectedWorkspacePath: string | null
  activeSessionPath: string | null
  onSelectSession: (path: string) => void
  onDeleteSession: (path: string) => void
  onNewSession: () => void
  onOpenWorkspace: () => void
  onSelectWorkspace: (path: string) => void
  onClose: () => void
}

export function Homescreen(props: Props) {
  const [query, setQuery] = createSignal('')

  const filtered = createMemo(() => {
    const q = query().trim()
    if (!q) return props.sessions
    return fuzzysort
      .go(q, props.sessions, { keys: ['title', 'cwd'], threshold: -10000 })
      .map((r) => r.obj)
  })

  const grouped = createMemo(() => groupSessions(filtered(), 'time'))
  const usageWorkspaceLabel = createMemo(() => {
    const path = props.selectedWorkspacePath
    if (!path) return 'All projects'
    const name = props.workspaces.find((w) => w.path === path)?.displayName?.trim()
    if (name) return name
    const parts = path.replace(/\/$/, '').split('/')
    return parts[parts.length - 1] || path
  })

  const usageRefreshKey = createMemo(() => ({
    workspacePath: props.selectedWorkspacePath ?? undefined,
    revision: props.sessions
      .map(
        (session) =>
          `${session.path}:${session.updatedAt}:${session.inputTokens}:${session.outputTokens}:${session.cacheReadTokens}:${session.cacheWriteTokens}:${session.cost}`
      )
      .join('|'),
  }))

  return (
    <div class="homescreen">
      <div class="homescreen-shell">
        <header class="overview-hero">
          <SignalMark decorative />
          <div>
            <span class="overview-eyebrow">OpenPi workbench</span>
            <h1>Overview</h1>
            <p>Move from attention to review without losing the thread.</p>
          </div>
          <button type="button" class="overview-primary" onClick={props.onNewSession}>
            New chat
          </button>
        </header>
        <section class="overview-lanes" aria-label="Project activity summary">
          <article>
            <span>Needs you</span>
            <strong>
              {props.sessions.filter((session) => session.runStatus === 'blocked').length}
            </strong>
          </article>
          <article>
            <span>In progress</span>
            <strong>{props.sessions.filter((session) => session.active).length}</strong>
          </article>
          <article>
            <span>Ready to review</span>
            <strong>
              {props.sessions.filter((session) => session.runStatus === 'review').length}
            </strong>
          </article>
          <article>
            <span>Recent</span>
            <strong>{props.sessions.length}</strong>
          </article>
        </section>
        <OperationalInbox
          sessions={props.sessions}
          workspaces={props.workspaces}
          onSelectSession={(path) => {
            props.onSelectSession(path)
            props.onClose()
          }}
        />
        <section class="overview-operations" aria-label="Operational inbox">
          <div class="overview-section-heading">
            <span>Project health</span>
            <span>{props.workspaces.length} projects</span>
          </div>
          <div class="overview-health-grid">
            <For each={props.workspaces.slice(0, 8)}>
              {(workspace) => {
                const projectSessions = () =>
                  props.sessions.filter((session) => session.cwd === workspace.path)
                const needsAttention = () =>
                  projectSessions().some((session) => session.runStatus === 'blocked')
                const reviewCount = () =>
                  projectSessions().filter((session) => session.runStatus === 'review').length
                return (
                  <button
                    type="button"
                    class="overview-health-card"
                    onClick={() => props.onSelectWorkspace(workspace.path)}
                  >
                    <span class="overview-health-name">{workspace.displayName}</span>
                    <span class={`overview-health-state${needsAttention() ? ' is-attention' : ''}`}>
                      {needsAttention()
                        ? 'Needs you'
                        : reviewCount() > 0
                          ? `${reviewCount()} ready to review`
                          : 'Safe to continue'}
                    </span>
                    <span class="overview-health-evidence">
                      {projectSessions().length} thread{projectSessions().length === 1 ? '' : 's'}
                    </span>
                  </button>
                )
              }}
            </For>
          </div>
        </section>
        <details class="overview-usage">
          <summary>Usage and costs</summary>
          <UsageCard
            workspacePath={props.selectedWorkspacePath}
            workspaceLabel={usageWorkspaceLabel()}
            refreshRevision={usageRefreshKey().revision}
          />
        </details>

        <div class="homescreen-main">
          {/* ── Left column: Projects ── */}
          <div class="homescreen-left">
            <div class="homescreen-left-header">
              <span class="homescreen-left-heading">Projects</span>
              <button
                type="button"
                class="homescreen-left-add"
                title="Open workspace"
                onClick={props.onOpenWorkspace}
              >
                <FolderOpen size={14} />
              </button>
            </div>

            <div class="homescreen-projects">
              <For
                each={props.workspaces}
                fallback={<div class="homescreen-empty-text">No projects</div>}
              >
                {(workspace) => {
                  const isSelected = workspace.path === props.selectedWorkspacePath
                  return (
                    <button
                      type="button"
                      class={`homescreen-project${isSelected ? ' is-selected' : ''}`}
                      onClick={() => props.onSelectWorkspace(workspace.path)}
                      title={workspace.path}
                    >
                      <span class="homescreen-project-name">{workspace.displayName}</span>
                    </button>
                  )
                }}
              </For>
            </div>
          </div>

          {/* ── Right column: Recent sessions ── */}
          <div class="homescreen-right">
            <div class="homescreen-search">
              <Search size={15} class="homescreen-search-icon" />

              <input
                class="homescreen-search-input"
                placeholder="Search sessions"
                value={query()}
                onInput={(e) => setQuery(e.currentTarget.value)}
                autofocus
              />
            </div>

            <div class="homescreen-right-header">
              <span />
              <button
                type="button"
                class="homescreen-new-session"
                onClick={props.onNewSession}
                title={`New session (${isMacPlatform() ? '⌘N' : 'Ctrl+N'})`}
              >
                <svg
                  aria-hidden="true"
                  width="13"
                  height="13"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  stroke-width="2"
                  stroke-linecap="round"
                  stroke-linejoin="round"
                >
                  <path d="M12 20h9" />
                  <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
                </svg>
                New session
              </button>
            </div>

            <div class="homescreen-sessions">
              <Show
                when={filtered().length > 0}
                fallback={
                  <div class="homescreen-empty">
                    {query().trim()
                      ? `No sessions matching "${query()}"`
                      : 'No sessions yet. Start a prompt to create the first thread.'}
                  </div>
                }
              >
                <For each={grouped()}>
                  {(group) => (
                    <section class="homescreen-group">
                      <div class="homescreen-group-label">{group.label}</div>
                      <For each={group.sessions}>
                        {(session) => {
                          const isActive = session.path === props.activeSessionPath
                          const _wsName = session.cwd.split('/').pop() ?? ''
                          return (
                            <div class={`homescreen-session${isActive ? ' is-active' : ''}`}>
                              <button
                                type="button"
                                class="homescreen-session-open"
                                onClick={() => {
                                  if (!isActive) props.onSelectSession(session.path)
                                  props.onClose()
                                }}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter' || e.key === ' ') {
                                    e.preventDefault()
                                    if (!isActive) props.onSelectSession(session.path)
                                    props.onClose()
                                  } else if (e.key === 'Delete' || e.key === 'Backspace') {
                                    e.preventDefault()
                                    props.onDeleteSession(session.path)
                                  }
                                }}
                              >
                                <span class="homescreen-session-title">
                                  {session.title || 'Untitled session'}
                                </span>
                              </button>
                              <span class="homescreen-session-meta">
                                <button
                                  type="button"
                                  class="homescreen-session-delete"
                                  aria-label={`Delete session ${session.title || 'Untitled session'}`}
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    props.onDeleteSession(session.path)
                                  }}
                                >
                                  <Trash2 size={12} strokeWidth={1.5} aria-hidden="true" />
                                </button>
                                {formatRelativeTime(session.updatedAt)}
                              </span>
                            </div>
                          )
                        }}
                      </For>
                    </section>
                  )}
                </For>
              </Show>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
