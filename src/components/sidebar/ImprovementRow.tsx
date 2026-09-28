import { Bot, Sparkles } from 'lucide-solid'
import { Show } from 'solid-js'

interface Props {
  pendingCount: number
  activeCount: number
  active: boolean
  onOpen: () => void
}

export function ImprovementRow(props: Props) {
  return (
    <section class={`navigator-improvement${props.active ? ' is-active' : ''}`}>
      <button
        type="button"
        class="navigator-improvement-main"
        aria-label="Open Self Improvement chat"
        onClick={props.onOpen}
      >
        <span class="navigator-improvement-icon">
          <Sparkles size={15} />
        </span>
        <span class="navigator-improvement-copy">
          <strong>Self Improvement</strong>
          <small>Evidence-backed improvement control room</small>
        </span>
        <Show
          when={props.activeCount > 0}
          fallback={
            <Show when={props.pendingCount > 0}>
              <span class="navigator-improvement-count">{props.pendingCount}</span>
            </Show>
          }
        >
          <Bot size={15} class="navigator-improvement-running" />
        </Show>
      </button>
    </section>
  )
}
