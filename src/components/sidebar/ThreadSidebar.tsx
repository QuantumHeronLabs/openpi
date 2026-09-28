import { Archive, ArchiveRestore, Grid3X3, PanelLeftClose, Plus, Search, X } from 'lucide-solid'
import { createEffect, createMemo, createSignal, For, Show } from 'solid-js'
import type { CompanionViews } from '../../lib/companionView'
import type {
  ArchivedSessionItem,
  ConnectionStatus,
  SessionListItem,
  WorkspaceInfo,
} from '../../lib/ipc'
import {
  expandProject,
  isProjectExpanded,
  type NavigatorExpandedState,
  pruneExpandedState,
  toggleProjectExpanded,
} from '../../lib/navigatorState'
import { sidebarProjects } from '../../lib/sidebarView'
import { buildThreadTree, threadLabel } from '../../lib/threadTree'
import { ImprovementRow } from './ImprovementRow'
import { Project } from './Project'

const EXPANDED_KEY = 'openpi.navigator.v1.expanded'

interface ThreadSidebarProps {
  sessions: SessionListItem[]
  workspaces: WorkspaceInfo[]
  selectedWorkspacePath: string | null
  activeSessionPath: string | null
  runningSessionPaths: ReadonlySet<string>
  connectionStates: Record<string, ConnectionStatus>
  width: number
  onSelectSession: (path: string) => void
  pinnedSessionPaths: ReadonlySet<string>
  onNewSession: () => void
  onSelectWorkspace: (path: string) => void
  onOpenWorkspace: () => void
  onCollapse: () => void
  companions: CompanionViews
  onShowSiege: () => void
  archivedSessions: ArchivedSessionItem[]
  showArchived: boolean
  onToggleArchived: () => void
  onArchiveProject: (label: string, paths: string[]) => void
  onTogglePinSession: (path: string) => void
  onRenameSession: (path: string) => void
  onRestoreArchived: (archivedPath: string, originalPath: string) => void
  improvement: { pendingCount: number; activeCount: number; controlSessionPath: string | null }
  onOpenImprovement: () => void
}

function savedExpanded(): NavigatorExpandedState {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(EXPANDED_KEY) ?? '{}')
    return booleanRecord(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function booleanRecord(value: unknown): value is NavigatorExpandedState {
  return (
    typeof value === 'object' &&
    value !== null &&
    Object.values(value).every((entry) => typeof entry === 'boolean')
  )
}

export function ThreadSidebar(props: ThreadSidebarProps) {
  const [query, setQuery] = createSignal('')
  const [expanded, setExpanded] = createSignal(savedExpanded())
  const groupedSessions = createMemo(() =>
    props.sessions
      .filter((session) => session.path !== props.improvement.controlSessionPath)
      .map((session) => ({
        ...session,
        workspacePath: session.projectPath ?? session.workspacePath,
        workspaceName: session.projectName ?? session.workspaceName,
      }))
  )
  const tree = createMemo(() =>
    buildThreadTree(groupedSessions(), props.workspaces, props.activeSessionPath)
  )
  const projects = createMemo(() =>
    sidebarProjects(tree(), props.companions, props.connectionStates, query())
  )
  createEffect(() => {
    const validPaths = new Set(tree().map((project) => project.path))
    const previous = expanded()
    const next = pruneExpandedState(previous, validPaths)
    if (Object.keys(previous).length === Object.keys(next).length) return
    setExpanded(next)
    localStorage.setItem(EXPANDED_KEY, JSON.stringify(next))
  })
  const archivedGroups = createMemo(() => {
    const groups = new Map<string, ArchivedSessionItem[]>()
    for (const item of props.archivedSessions) {
      const projectPath = item.projectPath
      const project = projectPath
        ? (props.workspaces.find((workspace) => workspace.path === projectPath)?.displayName ??
          projectPath)
        : item.workspaceName
      groups.set(project, [...(groups.get(project) ?? []), item])
    }
    return [...groups.entries()]
  })
  const isExpanded = (path: string, active: boolean) =>
    isProjectExpanded(expanded(), path, active, Boolean(query()))
  const toggle = (path: string, active: boolean) => {
    if (query()) return
    setExpanded((previous) => {
      const next = toggleProjectExpanded(previous, path, active)
      localStorage.setItem(EXPANDED_KEY, JSON.stringify(next))
      return next
    })
  }
  const selectProject = (path: string) => {
    props.onSelectWorkspace(path)
    if (query()) return
    setExpanded((previous) => {
      const next = expandProject(previous, path)
      if (next === previous) return previous
      localStorage.setItem(EXPANDED_KEY, JSON.stringify(next))
      return next
    })
  }
  return (
    <nav
      class="thread-sidebar"
      style={{ width: `${props.width}px`, 'min-width': `${props.width}px` }}
      aria-label="Projects and chats"
    >
      <header class="navigator-header">
        <div class="navigator-heading">
          <span>Projects</span>
          <small>{projects().length}</small>
        </div>
        <div class="navigator-header-actions">
          <button type="button" class="navigator-add" onClick={props.onOpenWorkspace}>
            <Plus size={14} /> Add Project
          </button>
          <button
            type="button"
            class="thread-sidebar-icon-btn"
            title="Open Activity Grid"
            aria-label="Open Activity Grid"
            onClick={props.onShowSiege}
          >
            <Grid3X3 size={15} />
          </button>
          <button
            type="button"
            class="thread-sidebar-icon-btn"
            title={props.showArchived ? 'Show active chats' : 'Show archived chats'}
            aria-label={props.showArchived ? 'Show active chats' : 'Show archived chats'}
            onClick={props.onToggleArchived}
          >
            {props.showArchived ? <ArchiveRestore size={15} /> : <Archive size={15} />}
          </button>
          <button
            type="button"
            class="thread-sidebar-icon-btn"
            title="Hide sidebar"
            aria-label="Hide sidebar"
            onClick={props.onCollapse}
          >
            <PanelLeftClose size={15} />
          </button>
        </div>
      </header>
      <label class="navigator-search">
        <Search size={14} aria-hidden="true" />
        <input
          value={query()}
          onInput={(event) => setQuery(event.currentTarget.value)}
          placeholder="Search projects and chats"
          aria-label="Search projects and chats"
        />
        <Show when={query()}>
          <button type="button" aria-label="Clear project search" onClick={() => setQuery('')}>
            <X size={13} />
          </button>
        </Show>
      </label>
      <div class="thread-sidebar-body">
        <Show when={!props.showArchived}>
          <ImprovementRow
            pendingCount={props.improvement.pendingCount}
            activeCount={props.improvement.activeCount}
            active={props.improvement.controlSessionPath === props.activeSessionPath}
            onOpen={props.onOpenImprovement}
          />
        </Show>
        <Show
          when={props.showArchived ? archivedGroups().length > 0 : projects().length > 0}
          fallback={<p class="thread-sidebar-empty">No matching projects or chats.</p>}
        >
          <Show
            when={props.showArchived}
            fallback={
              <For each={projects()}>
                {(project) => (
                  <Project
                    project={project}
                    expanded={isExpanded(project.path, project.containsActive)}
                    selected={props.selectedWorkspacePath === project.path}
                    activeSessionPath={props.activeSessionPath}
                    runningSessionPaths={props.runningSessionPaths}
                    onSelectProject={() => selectProject(project.path)}
                    onToggle={() => toggle(project.path, project.containsActive)}
                    onSelectSession={props.onSelectSession}
                    pinnedSessionPaths={props.pinnedSessionPaths}
                    onArchiveSession={(path) =>
                      props.onArchiveProject(threadLabelForPath(project.threads, path), [path])
                    }
                    onTogglePinSession={props.onTogglePinSession}
                    onRenameSession={props.onRenameSession}
                    onNewSession={() => {
                      props.onSelectWorkspace(project.path)
                      props.onNewSession()
                    }}
                    onArchive={() =>
                      props.onArchiveProject(
                        project.displayName,
                        project.threads.map((thread) => thread.path)
                      )
                    }
                  />
                )}
              </For>
            }
          >
            <For each={archivedGroups()}>
              {([project, items]) => (
                <section class="navigator-project">
                  <div class="navigator-project-row">
                    <strong>{project}</strong>
                    <small>{items.length} archived</small>
                  </div>
                  <div class="navigator-chats">
                    <For each={items}>
                      {(item) => (
                        <button
                          type="button"
                          class="navigator-chat"
                          onClick={() =>
                            props.onRestoreArchived(item.archivedPath, item.originalPath)
                          }
                        >
                          <span class="navigator-chat-title">Restore archived chat</span>
                          <span class="navigator-chat-meta">
                            <time>{new Date(item.archivedAt).toLocaleDateString()}</time>
                          </span>
                        </button>
                      )}
                    </For>
                  </div>
                </section>
              )}
            </For>
          </Show>
        </Show>
      </div>
    </nav>
  )
}

function threadLabelForPath(sessions: SessionListItem[], path: string): string {
  const session = sessions.find((candidate) => candidate.path === path)
  return session ? threadLabel(session) : 'Chat'
}
