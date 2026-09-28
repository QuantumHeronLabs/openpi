import { createSignal, For, Show } from 'solid-js'
import type { CompanionEvidenceRef } from '../../lib/companion'
import type { CompanionProjectView } from '../../lib/companionView'
import { PulseArtwork, pulseState } from '../pulse/PulseArtwork'
import { LearningsView } from './LearningsView'

interface Props {
  view: CompanionProjectView | undefined
}

type Tab = 'now' | 'knowledge' | 'preferences'

function stateReason(view: CompanionProjectView): string {
  return (
    view.activity.openLoop ??
    (view.state.kind === 'idle'
      ? 'No evidence-backed work is currently open.'
      : (view.evidence[0]?.label ?? 'Evidence is unavailable.'))
  )
}

export function CompanionPanel(props: Props) {
  const [tab, setTab] = createSignal<Tab>('now')
  const updateAppearance = (
    view: CompanionProjectView,
    patch: Partial<CompanionProjectView['profile']['appearance']>
  ) =>
    void window.openpi.companion.updateProfile({
      projectId: view.projectId,
      expectedRevision: view.profile.revision,
      patch: { appearance: { ...view.profile.appearance, ...patch } },
    })

  return (
    <section class="companion-panel pulse-panel" aria-label="Project Pulse">
      <Show
        when={props.view}
        fallback={
          <>
            <header class="pulse-panel-header">
              <PulseArtwork state="idle" decorative />
              <div class="pulse-panel-title">
                <span>Project Pulse</span>
                <h2>No project selected</h2>
                <p>idle</p>
              </div>
            </header>
            <p class="companion-empty">Select a project to see evidence-backed activity.</p>
          </>
        }
      >
        {(profile) => (
          <>
            <header class="pulse-panel-header">
              <PulseArtwork state={pulseState(profile())} decorative />
              <div class="pulse-panel-title">
                <span>Project Pulse</span>
                <h2>{profile().profile.displayName}</h2>
                <p>{pulseState(profile()).replace('-', ' ')}</p>
              </div>
            </header>
            <div class="companion-panel-tabs" role="tablist" aria-label="Project Pulse details">
              <For each={['now', 'knowledge', 'preferences'] as const}>
                {(item) => (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={tab() === item}
                    classList={{ active: tab() === item }}
                    onClick={() => setTab(item)}
                  >
                    {item[0].toUpperCase() + item.slice(1)}
                  </button>
                )}
              </For>
            </div>
            <Show when={tab() === 'now'}>
              <div class="companion-panel-body">
                <p class="companion-reason">{stateReason(profile())}</p>
                <h3>Evidence</h3>
                <EvidenceList profile={profile()} />
              </div>
            </Show>
            <Show when={tab() === 'knowledge'}>
              <div class="companion-panel-body">
                <LearningsView workspacePath={profile().projectPath} />
              </div>
            </Show>
            <Show when={tab() === 'preferences'}>
              <div class="companion-panel-body">
                <p class="companion-profile-note">
                  Pulse placement and motion are saved per project and never affect agent execution.
                </p>
                <button
                  type="button"
                  onClick={() =>
                    updateAppearance(profile(), { pinned: !profile().profile.appearance.pinned })
                  }
                >
                  {profile().profile.appearance.pinned
                    ? 'Unpin Project Pulse'
                    : 'Pin Project Pulse'}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    updateAppearance(profile(), {
                      motion: profile().profile.appearance.motion === 'full' ? 'reduced' : 'full',
                    })
                  }
                >
                  Motion: {profile().profile.appearance.motion}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    updateAppearance(profile(), {
                      visible: !profile().profile.appearance.visible,
                    })
                  }
                >
                  {profile().profile.appearance.visible
                    ? 'Hide Project Pulse'
                    : 'Show Project Pulse'}
                </button>
              </div>
            </Show>
          </>
        )}
      </Show>
    </section>
  )
}

function EvidenceList(props: { profile: CompanionProjectView }) {
  const entries = (): CompanionEvidenceRef[] => props.profile.evidence
  return (
    <ul class="companion-evidence-list">
      <For each={entries()} fallback={<li>No evidence required while idle.</li>}>
        {(entry) => (
          <li>
            <button
              type="button"
              disabled={!entry.uri || entry.available === false}
              onClick={() =>
                entry.uri &&
                void window.openpi.companion.openEvidence(props.profile.projectPath, entry.uri)
              }
            >
              {entry.label}
            </button>
            <small>{entry.available === false ? 'unavailable' : entry.kind}</small>
          </li>
        )}
      </For>
    </ul>
  )
}
