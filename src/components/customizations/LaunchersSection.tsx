import { FolderOpen, Pencil, Plus, Trash2 } from 'lucide-solid'
import { createSignal, For, onMount, Show } from 'solid-js'
import type { CustomLauncher } from '../../lib/launcher'

interface Props {
  cwd: string | null
  onError: (message: string) => void
}

const blank = () => ({
  id: undefined as string | undefined,
  label: '',
  executable: '',
  argumentsText: '{workspace}',
})

export function LaunchersSection(props: Props) {
  const [items, setItems] = createSignal<CustomLauncher[]>([])
  const [form, setForm] = createSignal(blank())
  const [saving, setSaving] = createSignal(false)

  const load = async () => {
    try {
      setItems(await window.openpi.listCustomLaunchers())
    } catch (error) {
      props.onError(error instanceof Error ? error.message : String(error))
    }
  }
  onMount(() => void load())

  const chooseExecutable = async () => {
    const executable = await window.openpi.pickLauncherExecutable()
    if (executable) setForm((value) => ({ ...value, executable }))
  }
  const save = async () => {
    const value = form()
    setSaving(true)
    try {
      const argumentsList = value.argumentsText
        .split(/\r?\n/)
        .map((item) => item.trim())
        .filter(Boolean)
      setItems(await window.openpi.saveCustomLauncher({ ...value, arguments: argumentsList }))
      setForm(blank())
    } catch (error) {
      props.onError(error instanceof Error ? error.message : String(error))
    } finally {
      setSaving(false)
    }
  }
  const edit = (item: CustomLauncher) =>
    setForm({
      id: item.id,
      label: item.label,
      executable: item.executable,
      argumentsText: item.arguments.join('\n'),
    })

  return (
    <section class="launcher-settings">
      <div class="launcher-settings-heading">
        <div>
          <h3>Workspace launchers</h3>
          <p>Launch local tools with the active workspace or task worktree.</p>
        </div>
        <button type="button" onClick={() => setForm(blank())}>
          <Plus size={13} /> New launcher
        </button>
      </div>
      <div class="launcher-form">
        <label>
          Name
          <input
            value={form().label}
            onInput={(event) =>
              setForm((value) => ({ ...value, label: event.currentTarget.value }))
            }
            placeholder="My editor"
          />
        </label>
        <label>
          Executable
          <div class="launcher-path">
            <input
              value={form().executable}
              onInput={(event) =>
                setForm((value) => ({ ...value, executable: event.currentTarget.value }))
              }
              placeholder="C:\\Tools\\Editor.exe"
            />
            <button
              type="button"
              onClick={() => void chooseExecutable()}
              aria-label="Choose executable"
            >
              <FolderOpen size={14} />
            </button>
          </div>
        </label>
        <label>
          Arguments <small>One per line. Use {'{workspace}'} for the active folder.</small>
          <textarea
            value={form().argumentsText}
            onInput={(event) =>
              setForm((value) => ({ ...value, argumentsText: event.currentTarget.value }))
            }
            rows={3}
          />
        </label>
        <div class="launcher-preview">
          Preview: {form().executable || 'executable'}{' '}
          {form().argumentsText.replaceAll('{workspace}', props.cwd ?? 'workspace')}
        </div>
        <div class="launcher-form-actions">
          <button
            type="button"
            onClick={() => void save()}
            disabled={saving() || !form().label.trim() || !form().executable.trim()}
          >
            {form().id ? 'Save changes' : 'Add launcher'}
          </button>
          <Show when={form().id}>
            <button type="button" onClick={() => setForm(blank())}>
              Cancel
            </button>
          </Show>
        </div>
      </div>
      <div class="launcher-custom-list">
        <For each={items()}>
          {(item) => (
            <div class="launcher-custom-row">
              <div>
                <strong>{item.label}</strong>
                <span>{item.executable}</span>
              </div>
              <div>
                <button type="button" onClick={() => edit(item)} aria-label={`Edit ${item.label}`}>
                  <Pencil size={13} />
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void window.openpi
                      .removeCustomLauncher(item.id)
                      .then(setItems)
                      .catch((error) =>
                        props.onError(error instanceof Error ? error.message : String(error))
                      )
                  }
                  aria-label={`Remove ${item.label}`}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            </div>
          )}
        </For>
      </div>
    </section>
  )
}
