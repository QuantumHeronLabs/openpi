import { BookOpen, Sparkles } from 'lucide-solid'
import { createMemo, createSignal, For, onMount, Show } from 'solid-js'
import { type InsightPayload, insightPayloadSchema } from '../../lib/insights'
import type { Message } from '../../types/session'
import { LearningsView } from '../companion/LearningsView'

interface SignalsPanelProps {
  workspacePath: string
  sessionPath: string | null
  messages: Message[]
  onFileClick: (path: string) => void
}

function insightsFromMessages(messages: Message[]): Array<{ id: string; insight: InsightPayload }> {
  return messages.flatMap((message) => {
    if (message.role !== 'assistant') return []
    return message.toolCards.flatMap((card) => {
      if (card.toolName !== 'emit_insight') return []
      const parsed = insightPayloadSchema.safeParse(card.args)
      return parsed.success ? [{ id: card.toolCallId, insight: parsed.data }] : []
    })
  })
}

export function SignalsPanel(props: SignalsPanelProps) {
  const [tab, setTab] = createSignal<'session' | 'notebook'>('session')
  const [showDigest, setShowDigest] = createSignal(true)
  const signals = createMemo(() => insightsFromMessages(props.messages))

  onMount(() => {
    void window.openpi.getPref('insights.show_digest').then((value) => {
      setShowDigest(value !== 'false')
    })
  })

  const openFirstEvidence = (insight: InsightPayload) => {
    const evidence = insight.evidence.find((item) => item.type === 'file')
    if (evidence) props.onFileClick(evidence.path)
  }
  return (
    <div class="signals-panel">
      <div class="signals-tabs">
        <button
          classList={{ 'is-active': tab() === 'session' }}
          type="button"
          onClick={() => setTab('session')}
        >
          <Sparkles size={13} /> This session
        </button>
        <button
          classList={{ 'is-active': tab() === 'notebook' }}
          type="button"
          onClick={() => {
            setTab('notebook')
          }}
        >
          <BookOpen size={13} /> Learnings
        </button>
      </div>
      <Show
        when={tab() === 'session'}
        fallback={<LearningsView workspacePath={props.workspacePath} />}
      >
        <div class="signals-list">
          <Show
            when={showDigest()}
            fallback={<p class="signals-empty">Session digest is hidden in Pi Signals settings.</p>}
          >
            <Show
              when={signals().length > 0}
              fallback={
                <p class="signals-empty">
                  Pi Signals will collect evidence-backed discoveries here as Pi works.
                </p>
              }
            >
              <For each={signals()}>
                {(signal) => (
                  <article class="signals-item">
                    <span class="signals-item-category">{signal.insight.category}</span>
                    <strong>{signal.insight.title}</strong>
                    <p>{signal.insight.explanation}</p>
                    <button type="button" onClick={() => openFirstEvidence(signal.insight)}>
                      Open evidence
                    </button>
                  </article>
                )}
              </For>
            </Show>
          </Show>
        </div>
      </Show>
    </div>
  )
}
