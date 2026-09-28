import { ShieldCheck, ShieldOff } from 'lucide-solid'
import { Show } from 'solid-js'

interface WorkspaceTrustSectionProps {
  cwd: string | null
  trusted: boolean | undefined
  onSetTrust: (trusted: boolean) => void
}

export function WorkspaceTrustSection(props: WorkspaceTrustSectionProps) {
  return (
    <section class="trust-banner">
      <Show
        when={props.cwd}
        fallback={
          <>
            <ShieldOff size={16} />
            <div>
              <strong>Workspace trust</strong>
              <span>Open a workspace to review or change its trust decision.</span>
            </div>
          </>
        }
      >
        <Show when={props.trusted !== undefined} fallback={<span>Checking workspace trust…</span>}>
          <Show
            when={props.trusted === true}
            fallback={
              <>
                <ShieldOff size={16} />
                <div>
                  <strong>Workspace is untrusted</strong>
                  <span>
                    Mobile Prompt, Queue, and Steer stay disabled until this workspace is trusted.
                  </span>
                </div>
                <button
                  type="button"
                  class="trust-banner-action"
                  onClick={() => props.onSetTrust(true)}
                >
                  Trust workspace
                </button>
              </>
            }
          >
            <ShieldCheck size={16} />
            <div>
              <strong>Workspace is trusted</strong>
              <span>Mobile control actions are available for live sessions when permitted.</span>
            </div>
            <button
              type="button"
              class="trust-banner-action"
              onClick={() => props.onSetTrust(false)}
            >
              Revoke trust
            </button>
          </Show>
        </Show>
      </Show>
    </section>
  )
}
