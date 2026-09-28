import { createSignal, For, onCleanup, onMount, Show } from 'solid-js'
import type { CodexReadiness, ImprovementHandoff, ImprovementSnapshot } from '../../lib/improvement'
import { ResearchForm } from './ResearchForm'

interface Props {
  openControlRoom: () => void
}

const empty: ImprovementSnapshot = {
  controlSessionPath: null,
  findings: [],
  cycles: [],
  discovery: [],
  research: [],
  settings: [],
  pendingCount: 0,
  activeCount: 0,
  queuedDiscoveryCount: 0,
}

export function ImprovementPanel(props: Props) {
  const [snapshot, setSnapshot] = createSignal<ImprovementSnapshot>(empty)
  const [error, setError] = createSignal<string | null>(null)
  const [codex, setCodex] = createSignal<CodexReadiness | null>(null)
  const [handoff, setHandoff] = createSignal<ImprovementHandoff | null>(null)
  const load = () =>
    void window.openpi.improvement
      .snapshot()
      .then((value) => {
        setSnapshot(value)
        setError(null)
      })
      .catch((cause) => setError(cause instanceof Error ? cause.message : String(cause)))

  onMount(() => {
    load()
    void window.openpi.improvement
      .codexReadiness()
      .then(setCodex)
      .catch(() => undefined)
    const unsubscribe = window.openpi.improvement.onChanged(load)
    onCleanup(unsubscribe)
  })

  const prepareHandoff = (findingId: string, revision: number) => {
    setError(null)
    void window.openpi.improvement
      .prepareCycle(findingId, revision, 'external')
      .then((value) => {
        setHandoff(value)
        load()
      })
      .catch((cause) => setError(cause instanceof Error ? cause.message : String(cause)))
  }

  const exportHandoff = (cycleId: string) => {
    setError(null)
    void window.openpi.improvement
      .exportHandoff(cycleId)
      .catch((cause) => setError(cause instanceof Error ? cause.message : String(cause)))
  }

  const researchNow = (projectPath: string) => {
    setError(null)
    void window.openpi.improvement
      .queueDiscovery(projectPath)
      .then(load)
      .catch((cause) => setError(cause instanceof Error ? cause.message : String(cause)))
  }

  const finishDiscovery = (id: string, revision: number, status: 'reviewed' | 'dismissed') => {
    setError(null)
    void window.openpi.improvement
      .setDiscoveryStatus(id, revision, status)
      .then(load)
      .catch((cause) => setError(cause instanceof Error ? cause.message : String(cause)))
  }

  return (
    <section class="improvement-panel">
      <header>
        <div>
          <h2>Self Improvement</h2>
          <p>Findings are evidence-backed and require a bounded candidate cycle.</p>
        </div>
        <button type="button" onClick={props.openControlRoom}>
          Open chat
        </button>
      </header>
      <Show when={error()}>{(message) => <p class="improvement-error">{message()}</p>}</Show>
      <div class="improvement-stats">
        <span>{snapshot().pendingCount} pending</span>
        <span>{snapshot().activeCount} active</span>
        <span>{snapshot().queuedDiscoveryCount} discovery</span>
      </div>
      <Show when={codex()}>
        {(readiness) => (
          <p class={readiness().available ? 'improvement-ready' : 'improvement-error'}>
            {readiness().available
              ? `Codex CLI ready${readiness().version ? ` · ${readiness().version}` : ''}`
              : readiness().reason}
          </p>
        )}
      </Show>
      <h3>Discovery queue</h3>
      <Show
        when={snapshot().discovery.length > 0}
        fallback={<p class="improvement-empty">No local discovery events are queued.</p>}
      >
        <div class="improvement-list">
          <For each={snapshot().discovery.slice(0, 12)}>
            {(item) => (
              <article>
                <small>
                  {item.source} · {item.status} · {item.eventCount} event
                  {item.eventCount === 1 ? '' : 's'}
                </small>
                <strong>
                  {item.projectPath.split(/[\\/]/).filter(Boolean).at(-1) ?? item.projectPath}
                </strong>
                <p>{item.evidenceUris.length} immutable evidence reference(s)</p>
                <Show when={item.status === 'queued'}>
                  <div class="improvement-actions">
                    <button
                      type="button"
                      onClick={() => finishDiscovery(item.id, item.revision, 'reviewed')}
                    >
                      Mark reviewed
                    </button>
                    <button
                      type="button"
                      onClick={() => finishDiscovery(item.id, item.revision, 'dismissed')}
                    >
                      Dismiss
                    </button>
                  </div>
                </Show>
              </article>
            )}
          </For>
        </div>
      </Show>
      <h3>Research snapshots</h3>
      <ResearchForm
        projects={snapshot().settings.filter((setting) => setting.targetEligible)}
        snapshots={snapshot().research}
        onImported={load}
        onError={setError}
      />
      <h3>Findings</h3>
      <Show
        when={snapshot().findings.length > 0}
        fallback={<p class="improvement-empty">No evidence-backed findings yet.</p>}
      >
        <div class="improvement-list">
          <For each={snapshot().findings.slice(0, 8)}>
            {(finding) => (
              <article>
                <small>
                  {finding.risk} risk · {finding.status}
                </small>
                <strong>{finding.title}</strong>
                <p>{finding.claim}</p>
                <Show when={finding.status === 'pending'}>
                  <div class="improvement-actions">
                    <button
                      type="button"
                      onClick={() =>
                        void window.openpi.improvement.setFindingStatus(
                          finding.id,
                          finding.revision,
                          'accepted'
                        )
                      }
                    >
                      Accept
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        void window.openpi.improvement.setFindingStatus(
                          finding.id,
                          finding.revision,
                          'rejected',
                          'Rejected by reviewer.'
                        )
                      }
                    >
                      Reject
                    </button>
                  </div>
                </Show>
                <Show when={finding.status === 'accepted'}>
                  <div class="improvement-actions">
                    <button
                      type="button"
                      onClick={() => prepareHandoff(finding.id, finding.revision)}
                    >
                      Prepare Codex handoff
                    </button>
                  </div>
                </Show>
              </article>
            )}
          </For>
        </div>
      </Show>
      <Show when={handoff()}>
        {(value) => (
          <section class="improvement-handoff">
            <h3>Prepared external handoff</h3>
            <p>
              Candidate cycle {value().cycle.id.slice(0, 8)} is queued against{' '}
              {value().cycle.baselineSha.slice(0, 12)}. No code has been changed.
            </p>
            <div class="improvement-actions">
              <button
                type="button"
                onClick={() => void navigator.clipboard.writeText(value().prompt)}
              >
                Copy Codex prompt
              </button>
              <button type="button" onClick={() => exportHandoff(value().cycle.id)}>
                Export evidence bundle
              </button>
            </div>
            <textarea readOnly value={value().prompt} aria-label="Codex handoff prompt" />
          </section>
        )}
      </Show>
      <h3>Cycles</h3>
      <Show
        when={snapshot().cycles.length > 0}
        fallback={<p class="improvement-empty">No candidate cycles have been prepared.</p>}
      >
        <div class="improvement-list">
          <For each={snapshot().cycles.slice(0, 8)}>
            {(cycle) => (
              <article>
                <small>
                  {cycle.executor} · {cycle.status}
                </small>
                <strong>{cycle.projectPath}</strong>
                <p>Baseline {cycle.baselineSha.slice(0, 12)}</p>
              </article>
            )}
          </For>
        </div>
      </Show>
      <h3>Project consent</h3>
      <div class="improvement-list">
        <For each={snapshot().settings}>
          {(setting) => (
            <article>
              <strong>
                {setting.projectPath.split(/[\\/]/).filter(Boolean).at(-1) ?? setting.projectPath}
              </strong>
              <label>
                <input
                  type="checkbox"
                  checked={setting.targetEligible}
                  onChange={(event) =>
                    void window.openpi.improvement.updateSettings({
                      projectPath: setting.projectPath,
                      expectedRevision: setting.revision,
                      targetEligible: event.currentTarget.checked,
                    })
                  }
                />{' '}
                Improve this project
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={setting.allowProviderExcerpts}
                  onChange={(event) =>
                    void window.openpi.improvement.updateSettings({
                      projectPath: setting.projectPath,
                      expectedRevision: setting.revision,
                      allowProviderExcerpts: event.currentTarget.checked,
                    })
                  }
                />{' '}
                Allow model excerpts
              </label>
              <Show when={setting.targetEligible}>
                <div class="improvement-actions">
                  <button type="button" onClick={() => researchNow(setting.projectPath)}>
                    Research now
                  </button>
                </div>
              </Show>
            </article>
          )}
        </For>
      </div>
    </section>
  )
}
