/**
 * RightPanel — source control + file tree tabs.
 */
import { createSignal, onCleanup, onMount, Show } from 'solid-js'
import type { CompanionViews } from '../../lib/companionView'
import type { GitChangedFile, GitFileDiff, GitSyncAction } from '../../lib/ipc'
import type { Message } from '../../types/session'
import { CompanionPanel } from '../companion/CompanionPanel'
import { FileTree } from '../git/FileTree'
import { GitPanel } from '../git/GitPanel'
import { ImprovementPanel } from '../improvement/ImprovementPanel'
import { SignalsPanel } from './SignalsPanel'

interface Props {
  visible: boolean
  cwd: string
  width: number
  onResize: (delta: number) => void
  changeCount: number | null
  onDiffOpen: (diff: GitFileDiff, files: GitChangedFile[], index: number) => void
  onCommitFileClick?: (commitHash: string, filePath: string, allFilePaths: string[]) => void
  onFileClick: (relPath: string) => void
  onFileDeleted: (relPath: string, isDir: boolean) => void
  onFileRenamed: (oldPath: string, newPath: string) => void
  onSyncLabelChange?: (label: string) => void
  onSyncActionChange?: (action: GitSyncAction | null) => void
  onSyncMessageChange?: (message: string | null) => void
  onOpenHistory?: () => void
  messages: Message[]
  sessionPath: string | null
  companions?: CompanionViews
}

export function RightPanel(props: Props) {
  const [sidebarTab, setSidebarTab] = createSignal<'review' | 'files' | 'context'>('files')
  const [contextTab, setContextTab] = createSignal<'signals' | 'pulse' | 'improve'>('signals')
  onMount(() => {
    const openCompanion = () => {
      setSidebarTab('context')
      setContextTab('pulse')
    }
    const openImprovement = () => {
      setSidebarTab('context')
      setContextTab('improve')
    }
    window.addEventListener('openpi:companion-open', openCompanion)
    window.addEventListener('openpi:improvement-open', openImprovement)
    onCleanup(() => {
      window.removeEventListener('openpi:companion-open', openCompanion)
      window.removeEventListener('openpi:improvement-open', openImprovement)
    })
  })

  return (
    <div class="rp-container" style={{ width: `${props.width}px` }}>
      <Show when={props.visible}>
        <div class="rp-sidebar-tabs">
          <button
            type="button"
            class={`rp-sidebar-tab${sidebarTab() === 'review' ? ' is-active' : ''}`}
            onClick={() => setSidebarTab('review')}
          >
            <Show when={props.changeCount && props.changeCount > 0} fallback="Review">
              <span class="rp-badge">{props.changeCount}</span>
              {' Review'}
            </Show>
          </button>
          <button
            type="button"
            class={`rp-sidebar-tab${sidebarTab() === 'files' ? ' is-active' : ''}`}
            onClick={() => setSidebarTab('files')}
          >
            Files
          </button>
          <button
            type="button"
            class={`rp-sidebar-tab${sidebarTab() === 'context' ? ' is-active' : ''}`}
            onClick={() => setSidebarTab('context')}
          >
            Context
          </button>
        </div>

        <div class="rp-sidebar-content">
          <Show when={sidebarTab() === 'review'}>
            <GitPanel
              cwd={props.cwd}
              activeTab="changes"
              hideHeader
              side="right"
              style={{ height: '100%', width: '100%', border: '0' }}
              onDiffOpen={props.onDiffOpen}
              onCommitFileClick={props.onCommitFileClick}
              onSyncLabelChange={props.onSyncLabelChange}
              onSyncActionChange={props.onSyncActionChange}
              onSyncMessageChange={props.onSyncMessageChange}
              onOpenHistory={props.onOpenHistory}
            />
          </Show>

          <Show when={sidebarTab() === 'files'}>
            <FileTree
              cwd={props.cwd}
              onFileClick={(path) => props.onFileClick(path)}
              onFileDeleted={props.onFileDeleted}
              onFileRenamed={props.onFileRenamed}
            />
          </Show>
          <Show when={sidebarTab() === 'context'}>
            <div class="rp-context-tabs">
              <button
                type="button"
                classList={{ 'is-active': contextTab() === 'signals' }}
                onClick={() => setContextTab('signals')}
              >
                Signals
              </button>
              <button
                type="button"
                classList={{ 'is-active': contextTab() === 'pulse' }}
                onClick={() => setContextTab('pulse')}
              >
                Pulse
              </button>
              <button
                type="button"
                classList={{ 'is-active': contextTab() === 'improve' }}
                onClick={() => setContextTab('improve')}
              >
                Improve
              </button>
            </div>
            <Show when={contextTab() === 'signals'}>
              <SignalsPanel
                workspacePath={props.cwd}
                sessionPath={props.sessionPath}
                messages={props.messages}
                onFileClick={props.onFileClick}
              />
            </Show>
            <Show when={contextTab() === 'pulse'}>
              <CompanionPanel
                view={Object.values(props.companions ?? {}).find(
                  (view) => view.projectPath === props.cwd
                )}
              />
            </Show>
            <Show when={contextTab() === 'improve'}>
              <ImprovementPanel
                openControlRoom={() => void window.openpi.improvement.openControlRoom()}
              />
            </Show>
          </Show>
        </div>
      </Show>
    </div>
  )
}
