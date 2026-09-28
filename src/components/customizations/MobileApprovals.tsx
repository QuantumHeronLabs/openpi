import { createSignal, For, onCleanup, onMount, Show } from 'solid-js'
import type { MobileApprovalItem } from '../../lib/mobileApproval'

interface MobileApprovalsProps {
  onError: (message: string) => void
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Could not load pending mobile approvals.'
}

/** Pending v1 mobile approvals, including a visible recovery state for failed IPC reads. */
export function MobileApprovals(props: MobileApprovalsProps) {
  const [approvals, setApprovals] = createSignal<MobileApprovalItem[]>([])
  const [loadError, setLoadError] = createSignal<string | null>(null)
  const [deciding, setDeciding] = createSignal(false)

  const load = async () => {
    try {
      setApprovals(await window.openpi.mobileApprovals.list())
      setLoadError(null)
    } catch (error) {
      setLoadError(errorMessage(error))
    }
  }

  onMount(() => {
    void load()
    const timer = setInterval(() => void load(), 1_000)
    onCleanup(() => clearInterval(timer))
  })

  const decide = async (item: MobileApprovalItem, approved: boolean) => {
    setDeciding(true)
    try {
      const action = { approvalId: item.approvalId, operationHash: item.operationHash }
      if (approved) await window.openpi.mobileApprovals.approve(action)
      else await window.openpi.mobileApprovals.deny(action)
      await load()
    } catch (error) {
      props.onError(errorMessage(error))
    } finally {
      setDeciding(false)
    }
  }

  return (
    <>
      <div class="osp-row">
        <div class="osp-row-left">
          <div class="osp-row-name">Desktop approvals</div>
          <div class="osp-row-desc">
            Mobile-origin actions stay blocked until you approve them here.
          </div>
        </div>
      </div>
      <Show
        when={loadError()}
        fallback={
          <Show
            when={approvals().length > 0}
            fallback={<div class="osp-update-output">No pending mobile approvals.</div>}
          >
            <For each={approvals()}>
              {(item) => (
                <div class="osp-row">
                  <div class="osp-row-left">
                    <div class="osp-row-name">{item.toolName} needs approval</div>
                    <div class="osp-row-desc">{item.reason}</div>
                  </div>
                  <div class="osp-row-right osp-row-right-actions">
                    <button
                      type="button"
                      class="osp-action-btn"
                      disabled={deciding()}
                      onClick={() => void decide(item, false)}
                    >
                      Deny
                    </button>
                    <button
                      type="button"
                      class="osp-action-btn"
                      disabled={deciding()}
                      onClick={() => void decide(item, true)}
                    >
                      Approve
                    </button>
                  </div>
                </div>
              )}
            </For>
          </Show>
        }
      >
        {(message) => (
          <div class="osp-update-output" role="alert">
            <div>Could not load pending mobile approvals: {message()}</div>
            <button type="button" class="osp-action-btn" onClick={() => void load()}>
              Retry pending approvals
            </button>
          </div>
        )}
      </Show>
    </>
  )
}
