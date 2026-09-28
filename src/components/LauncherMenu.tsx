import {
  Box,
  ChevronDown,
  Code2,
  FolderOpen,
  GitBranch,
  MonitorCog,
  TerminalSquare,
} from 'lucide-solid'
import { createEffect, createSignal, For, Show } from 'solid-js'
import type { Launcher, LauncherCategory, LauncherIcon } from '../lib/launcher'

interface Props {
  remote: boolean
  onManage: () => void
  onError: (message: string) => void
}

const GROUPS: Array<{ id: LauncherCategory; label: string }> = [
  { id: 'editors', label: 'Editors & IDEs' },
  { id: 'terminals', label: 'Terminals' },
  { id: 'system', label: 'System' },
]

function LauncherIconView(props: { icon: LauncherIcon }) {
  const icons = {
    code: Code2,
    'visual-studio': MonitorCog,
    jetbrains: Box,
    android: Box,
    folder: FolderOpen,
    terminal: TerminalSquare,
    git: GitBranch,
    wsl: TerminalSquare,
    custom: Code2,
  } as const
  const Icon = icons[props.icon]
  return <Icon size={15} />
}

export function LauncherMenu(props: Props) {
  const [open, setOpen] = createSignal(false)
  const [loading, setLoading] = createSignal(false)
  const [launchers, setLaunchers] = createSignal<Launcher[]>([])
  const [message, setMessage] = createSignal<string | null>(null)

  const load = async (refresh = false) => {
    setLoading(true)
    setMessage(null)
    try {
      setLaunchers(
        refresh ? await window.openpi.refreshLaunchers() : await window.openpi.listLaunchers()
      )
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error))
    } finally {
      setLoading(false)
    }
  }

  createEffect(() => {
    if (open()) void load()
  })

  const launch = async (launcher: Launcher) => {
    if (props.remote) return
    try {
      await window.openpi.launchLauncher(launcher.id)
      setMessage(`Opened ${launcher.label}`)
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error)
      setMessage(text)
      props.onError(text)
    }
  }

  return (
    <div class="launcher-menu no-drag">
      <button
        type="button"
        class="topbar-icon-btn launcher-trigger"
        onClick={() => setOpen((value) => !value)}
        title="Open workspace in an app"
        aria-label="Open workspace in an app"
        aria-expanded={open()}
      >
        <Code2 size={15} />
        <ChevronDown size={11} />
      </button>
      <Show when={open()}>
        <div class="launcher-popover" role="menu" aria-label="Open workspace in">
          <Show when={props.remote}>
            <p class="launcher-notice">
              Local apps cannot open an SSH or persistent-runner workspace.
            </p>
          </Show>
          <Show when={!props.remote && loading()}>
            <p class="launcher-notice">Detecting installed apps…</p>
          </Show>
          <Show when={!props.remote && !loading() && launchers().length === 0}>
            <p class="launcher-notice">No supported apps were detected.</p>
          </Show>
          <Show when={!props.remote && !loading()}>
            <For each={GROUPS}>
              {(group) => {
                const entries = () => launchers().filter((item) => item.category === group.id)
                return (
                  <Show when={entries().length > 0}>
                    <section class="launcher-group">
                      <span class="launcher-group-label">{group.label}</span>
                      <For each={entries()}>
                        {(launcher) => (
                          <button
                            type="button"
                            class="launcher-item"
                            role="menuitem"
                            onClick={() => void launch(launcher)}
                            title={launcher.detail ?? launcher.label}
                          >
                            <LauncherIconView icon={launcher.icon} />
                            <span>{launcher.label}</span>
                          </button>
                        )}
                      </For>
                    </section>
                  </Show>
                )
              }}
            </For>
          </Show>
          <div class="launcher-footer">
            <button type="button" onClick={() => void load(true)}>
              Refresh detection
            </button>
            <button
              type="button"
              onClick={() => {
                setOpen(false)
                props.onManage()
              }}
            >
              Manage launchers…
            </button>
          </div>
          <Show when={message()}>{(text) => <p class="launcher-result">{text()}</p>}</Show>
        </div>
      </Show>
    </div>
  )
}
