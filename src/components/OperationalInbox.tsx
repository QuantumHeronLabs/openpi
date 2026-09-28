import { For, Show } from 'solid-js'
import type { SessionListItem, WorkspaceInfo } from '../lib/ipc'
import { formatRelativeTime } from '../lib/sessionView'

interface Props {
  sessions: SessionListItem[]
  workspaces: WorkspaceInfo[]
  onSelectSession: (path: string) => void
}

interface LaneProps {
  label: string
  sessions: SessionListItem[]
  workspaces: WorkspaceInfo[]
  onSelectSession: (path: string) => void
}

function Lane(props: LaneProps) {
  return (
    <Show when={props.sessions.length > 0}>
      <section class="overview-inbox-lane">
        <div class="overview-section-heading">
          <span>{props.label}</span>
          <span>{props.sessions.length}</span>
        </div>
        <div class="overview-inbox-rows">
          <For each={props.sessions.slice(0, 5)}>
            {(session) => {
              const workspace = props.workspaces.find((item) => item.path === session.cwd)
              const detail =
                session.runStatus === 'blocked'
                  ? 'Needs attention'
                  : session.runStatus === 'review'
                    ? 'Review ready'
                    : session.active
                      ? 'Working'
                      : 'Recent activity'
              return (
                <button
                  type="button"
                  class="overview-inbox-row"
                  onClick={() => props.onSelectSession(session.path)}
                >
                  <span class="overview-inbox-row-copy">
                    <strong>{session.title || 'Untitled thread'}</strong>
                    <small>
                      {detail} · {workspace?.displayName ?? 'Project'}
                    </small>
                  </span>
                  <time dateTime={session.updatedAt}>{formatRelativeTime(session.updatedAt)}</time>
                </button>
              )
            }}
          </For>
        </div>
      </section>
    </Show>
  )
}

export function OperationalInbox(props: Props) {
  const needsAttention = () => props.sessions.filter((session) => session.runStatus === 'blocked')
  const working = () => props.sessions.filter((session) => session.active)
  const readyForReview = () => props.sessions.filter((session) => session.runStatus === 'review')
  const recent = () => props.sessions.filter((session) => !session.active).slice(0, 12)

  return (
    <section class="overview-inbox" aria-label="Operational inbox">
      <Lane
        label="Needs you"
        sessions={needsAttention()}
        workspaces={props.workspaces}
        onSelectSession={props.onSelectSession}
      />
      <Lane
        label="Working"
        sessions={working()}
        workspaces={props.workspaces}
        onSelectSession={props.onSelectSession}
      />
      <Lane
        label="Ready to review"
        sessions={readyForReview()}
        workspaces={props.workspaces}
        onSelectSession={props.onSelectSession}
      />
      <Lane
        label="Recent"
        sessions={recent()}
        workspaces={props.workspaces}
        onSelectSession={props.onSelectSession}
      />
      <Show when={props.sessions.length === 0}>
        <p class="overview-inbox-empty">
          No operational work yet. Start a thread when you’re ready.
        </p>
      </Show>
    </section>
  )
}
