import { createEffect, createSignal, For, Show } from 'solid-js'
import type { ImprovementSettings, ResearchSnapshot } from '../../lib/improvement'

interface Props {
  projects: ImprovementSettings[]
  snapshots: ResearchSnapshot[]
  onImported: () => void
  onError: (message: string) => void
}

export function ResearchForm(props: Props) {
  const [projectPath, setProjectPath] = createSignal('')
  const [url, setUrl] = createSignal('')
  const [title, setTitle] = createSignal('')
  const [excerpt, setExcerpt] = createSignal('')
  const [pending, setPending] = createSignal(false)

  createEffect(() => {
    if (!props.projects.some((item) => item.projectPath === projectPath()))
      setProjectPath(props.projects[0]?.projectPath ?? '')
  })

  const submit = (event: SubmitEvent) => {
    event.preventDefault()
    if (!projectPath()) return
    setPending(true)
    void window.openpi.improvement
      .importResearch({
        projectPath: projectPath(),
        url: url(),
        title: title(),
        excerpt: excerpt(),
      })
      .then(() => {
        setUrl('')
        setTitle('')
        setExcerpt('')
        props.onImported()
      })
      .catch((cause) => props.onError(cause instanceof Error ? cause.message : String(cause)))
      .finally(() => setPending(false))
  }

  return (
    <>
      <Show
        when={props.projects.length > 0}
        fallback={<p class="improvement-empty">Enable a project before importing research.</p>}
      >
        <form class="improvement-handoff" onSubmit={submit}>
          <select
            aria-label="Research target project"
            value={projectPath()}
            onChange={(event) => setProjectPath(event.currentTarget.value)}
          >
            <For each={props.projects}>
              {(project) => <option value={project.projectPath}>{project.projectPath}</option>}
            </For>
          </select>
          <input
            required
            type="url"
            maxlength="2048"
            placeholder="Research source URL"
            value={url()}
            onInput={(event) => setUrl(event.currentTarget.value)}
          />
          <input
            required
            maxlength="240"
            placeholder="Source title"
            value={title()}
            onInput={(event) => setTitle(event.currentTarget.value)}
          />
          <textarea
            required
            maxlength="1500"
            placeholder="Bounded excerpt (untrusted evidence)"
            value={excerpt()}
            onInput={(event) => setExcerpt(event.currentTarget.value)}
          />
          <div class="improvement-actions">
            <button type="submit" disabled={pending()}>
              {pending() ? 'Importing…' : 'Import snapshot'}
            </button>
          </div>
        </form>
      </Show>
      <Show when={props.snapshots.length > 0}>
        <div class="improvement-list">
          <For each={props.snapshots.slice(0, 8)}>
            {(item) => (
              <article>
                <small>untrusted research · {new Date(item.retrievedAt).toLocaleString()}</small>
                <strong>{item.title}</strong>
                <p>{item.url}</p>
              </article>
            )}
          </For>
        </div>
      </Show>
    </>
  )
}
