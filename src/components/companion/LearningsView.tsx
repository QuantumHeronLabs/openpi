import { createEffect, createSignal, For, onCleanup, Show } from 'solid-js'
import type {
  EvidenceResolution,
  MemoryKind,
  ProjectLearningSnapshot,
  ProjectMemory,
} from '../../lib/projectLearning'
import { EvidenceView } from './EvidenceView'

interface Props {
  workspacePath: string
}
interface Draft {
  insightId: string | null
  memory: ProjectMemory | null
  kind: MemoryKind
  title: string
  body: string
  tags: string
}

function message(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}
function memoryKind(value: string): MemoryKind {
  if (value === 'fact' || value === 'convention' || value === 'decision' || value === 'pitfall')
    return value
  return 'fact'
}

export function LearningsView(props: Props) {
  const [snapshot, setSnapshot] = createSignal<ProjectLearningSnapshot | null>(null)
  const [error, setError] = createSignal<string | null>(null)
  const [draft, setDraft] = createSignal<Draft | null>(null)
  const [evidence, setEvidence] = createSignal<EvidenceResolution | null>(null)

  const load = () => {
    if (!props.workspacePath) return
    void window.openpi.learning
      .list(props.workspacePath)
      .then(setSnapshot)
      .catch((cause) => setError(message(cause)))
  }
  createEffect(() => {
    props.workspacePath
    load()
  })
  const unlisten = window.openpi.learning.onChanged((workspacePath) => {
    if (workspacePath === props.workspacePath) load()
  })
  onCleanup(unlisten)

  const setStatus = (memory: ProjectMemory, status: ProjectMemory['status']) =>
    void window.openpi.learning
      .setStatus(props.workspacePath, status, {
        id: memory.id,
        expectedRevision: memory.revision,
      })
      .then(load)
      .catch((cause) => setError(message(cause)))

  const openPromotion = async (insightId: string) => {
    try {
      const defaults = await window.openpi.learning.defaults(props.workspacePath, insightId)
      setDraft({ ...defaults, insightId, memory: null, tags: defaults.tags.join(', ') })
    } catch (cause) {
      setError(message(cause))
    }
  }
  const promote = async () => {
    const value = draft()
    if (!value) return
    try {
      const tags = value.tags
        .split(',')
        .map((tag) => tag.trim())
        .filter(Boolean)
      if (value.memory) {
        await window.openpi.learning.update(props.workspacePath, {
          id: value.memory.id,
          expectedRevision: value.memory.revision,
          kind: value.kind,
          title: value.title,
          body: value.body,
          tags,
        })
      } else if (value.insightId) {
        await window.openpi.learning.promote({
          workspacePath: props.workspacePath,
          insightId: value.insightId,
          kind: value.kind,
          title: value.title,
          body: value.body,
          tags,
        })
      }
      setDraft(null)
      load()
    } catch (cause) {
      setError(message(cause))
    }
  }
  const editMemory = (memory: ProjectMemory) => {
    setDraft({
      insightId: null,
      memory,
      kind: memory.kind,
      title: memory.title,
      body: memory.body,
      tags: memory.tags.join(', '),
    })
  }
  const enableRecall = (data: ProjectLearningSnapshot) => {
    const contextSources: Array<'session' | 'runs' | 'review' | 'signals' | 'memory'> =
      data.policy.contextSources.includes('memory')
        ? data.policy.contextSources
        : [...data.policy.contextSources, 'memory']
    void window.openpi.companion
      .updateProfile({
        projectId: data.projectId,
        expectedRevision: data.policy.revision,
        patch: { memoryPolicy: 'curated', contextSources },
      })
      .then(load)
      .catch((cause) => setError(message(cause)))
  }
  const openEvidence = (uri: string) =>
    void window.openpi.learning
      .openEvidence(props.workspacePath, uri)
      .then(setEvidence)
      .catch((cause) => setError(message(cause)))
  const markForImprovement = (insightId: string) =>
    void window.openpi.improvement
      .captureSignal(insightId)
      .then(() => window.dispatchEvent(new Event('openpi:improvement-open')))
      .catch((cause) => setError(message(cause)))

  return (
    <div class="learnings-view">
      <Show when={error()}>{(value) => <p class="companion-reason">{value()}</p>}</Show>
      <Show when={snapshot()} keyed fallback={<p class="companion-empty">Loading learnings…</p>}>
        {(data) => (
          <>
            <Show
              when={
                data.policy.memoryPolicy !== 'curated' ||
                !data.policy.contextSources.includes('memory')
              }
            >
              <button type="button" onClick={() => enableRecall(data)}>
                Enable recall
              </button>
            </Show>
            <Show when={draft()} keyed>
              {(value) => (
                <form
                  class="signals-item"
                  onSubmit={(event) => {
                    event.preventDefault()
                    void promote()
                  }}
                >
                  <strong>{value.memory ? 'Edit project memory' : 'Review memory proposal'}</strong>
                  <label>
                    Kind
                    <select
                      value={value.kind}
                      onInput={(event) =>
                        setDraft({ ...value, kind: memoryKind(event.currentTarget.value) })
                      }
                    >
                      <option value="fact">Fact</option>
                      <option value="convention">Convention</option>
                      <option value="decision">Decision</option>
                      <option value="pitfall">Pitfall</option>
                    </select>
                  </label>
                  <label>
                    Title
                    <input
                      value={value.title}
                      onInput={(event) => setDraft({ ...value, title: event.currentTarget.value })}
                    />
                  </label>
                  <label>
                    Details
                    <textarea
                      value={value.body}
                      onInput={(event) => setDraft({ ...value, body: event.currentTarget.value })}
                    />
                  </label>
                  <label>
                    Tags
                    <input
                      value={value.tags}
                      onInput={(event) => setDraft({ ...value, tags: event.currentTarget.value })}
                    />
                  </label>
                  <button type="submit">
                    {value.memory ? 'Save pending revision' : 'Create pending memory'}
                  </button>
                  <button type="button" onClick={() => setDraft(null)}>
                    Cancel
                  </button>
                </form>
              )}
            </Show>
            <EvidenceView evidence={evidence()} />
            <h3>Saved Signals</h3>
            <For
              each={data.savedInsights}
              fallback={<p class="companion-empty">Save a Pi Signal to propose project memory.</p>}
            >
              {(signal) => (
                <article class="signals-item">
                  <strong>{signal.title}</strong>
                  <p>{signal.explanation}</p>
                  <Show when={signal.knowledgeCandidate}>
                    <small>Worth keeping</small>
                  </Show>
                  <button type="button" onClick={() => void openPromotion(signal.id)}>
                    Promote to memory
                  </button>
                  <button type="button" onClick={() => markForImprovement(signal.id)}>
                    Mark for improvement
                  </button>
                  <button
                    type="button"
                    onClick={() => openEvidence(`evidence://signal/${signal.id}/entry`)}
                  >
                    Open evidence
                  </button>
                </article>
              )}
            </For>
            <h3>Project Memory</h3>
            <For
              each={data.memories}
              fallback={<p class="companion-empty">No project memory yet.</p>}
            >
              {(memory) => (
                <article class="signals-item">
                  <small>
                    {memory.kind} · {memory.confidence} · {memory.status}
                  </small>
                  <strong>{memory.title}</strong>
                  <p>{memory.body}</p>
                  <For each={memory.evidenceUris}>
                    {(uri) => (
                      <button type="button" onClick={() => openEvidence(uri)}>
                        Open evidence
                      </button>
                    )}
                  </For>
                  <button type="button" onClick={() => editMemory(memory)}>
                    Edit
                  </button>
                  <Show when={memory.status === 'pending'}>
                    <button type="button" onClick={() => setStatus(memory, 'approved')}>
                      Approve
                    </button>
                    <button type="button" onClick={() => setStatus(memory, 'rejected')}>
                      Reject
                    </button>
                  </Show>
                  <Show when={memory.status === 'approved'}>
                    <button type="button" onClick={() => setStatus(memory, 'stale')}>
                      Mark stale
                    </button>
                  </Show>
                  <Show when={memory.status === 'rejected' || memory.status === 'stale'}>
                    <button type="button" onClick={() => setStatus(memory, 'pending')}>
                      Reopen
                    </button>
                  </Show>
                </article>
              )}
            </For>
            <h3>Skill proposals</h3>
            <For
              each={data.skills}
              fallback={
                <p class="companion-empty">Repeated verified procedures will appear here.</p>
              }
            >
              {(skill) => (
                <article class="signals-item">
                  <strong>{skill.title}</strong>
                  <p>{skill.status}</p>
                </article>
              )}
            </For>
          </>
        )}
      </Show>
    </div>
  )
}
