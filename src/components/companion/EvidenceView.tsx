import { For, Show } from 'solid-js'
import type { EvidenceResolution } from '../../lib/projectLearning'

export function EvidenceView(props: { evidence: EvidenceResolution | null }) {
  return (
    <Show when={props.evidence} keyed>
      {(item) => (
        <section class="signals-item" aria-label="Evidence source">
          <strong>Evidence</strong>
          <p>{item.uri}</p>
          <Show when={item.availability === 'unavailable'}>
            <p>{item.reason}</p>
          </Show>
          <Show when={item.kind === 'signal' && item.availability === 'available'}>
            <p>
              Signal tool call: {item.kind === 'signal' ? item.toolCallId : null}
              {item.kind === 'signal' && !item.sessionAvailable ? ' (source chat unavailable)' : ''}
            </p>
            <For each={item.kind === 'signal' ? item.evidence : []}>
              {(reference) => (
                <p>
                  {reference.type === 'file'
                    ? `${reference.path}${reference.startLine ? `:${reference.startLine}` : ''}`
                    : reference.description}
                </p>
              )}
            </For>
          </Show>
          <Show when={item.kind === 'run' && item.availability === 'available'}>
            <p>Reviewed receipt: {item.kind === 'run' ? item.receipt?.headSha.slice(0, 12) : ''}</p>
            <For each={item.kind === 'run' ? item.checks : []}>
              {(check) => <p>{`${check.result}: ${check.label}`}</p>}
            </For>
            <For each={item.kind === 'run' ? item.files : []}>{(file) => <p>{file}</p>}</For>
          </Show>
        </section>
      )}
    </Show>
  )
}
