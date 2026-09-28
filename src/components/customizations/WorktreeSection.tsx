import { createSignal, onMount } from 'solid-js'

const WORKTREE_ROOT_KEY = 'runs.worktreeRoot'

export function WorktreeSection() {
  const [root, setRoot] = createSignal('')
  const [saved, setSaved] = createSignal(false)

  onMount(() => {
    void window.openpi.getPref(WORKTREE_ROOT_KEY).then((value) => setRoot(value ?? ''))
  })

  const save = () => {
    void window.openpi.setPref(WORKTREE_ROOT_KEY, root().trim())
    setSaved(true)
    setTimeout(() => setSaved(false), 1500)
  }

  return (
    <section class="osp-section">
      <div class="osp-section-head">Managed worktrees</div>
      <div class="osp-row osp-row-last osp-row--stacked">
        <div class="osp-row-left">
          <div class="osp-row-name">Worktree root</div>
          <div class="osp-row-desc">
            Leave empty to create tasks beside each repository in a <code>worktrees</code> folder.
            Existing tasks keep their recorded location.
          </div>
        </div>
        <div class="osp-row-right">
          <input
            value={root()}
            placeholder="Derived beside each repository"
            onInput={(event) => setRoot(event.currentTarget.value)}
          />
          <button class="osp-action-btn" type="button" onClick={save}>
            {saved() ? 'Saved' : 'Save'}
          </button>
        </div>
      </div>
    </section>
  )
}
