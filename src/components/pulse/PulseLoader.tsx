import { type Component, Show } from 'solid-js'
import idleUrl from '../../assets/signal/runtime/pulse-idle.png?url'
import workingUrl from '../../assets/signal/runtime/pulse-working.png?url'

export type PulseLoaderPhase = 'session' | 'history' | 'operation'

interface Props {
  phase: PulseLoaderPhase
  label?: string
  compact?: boolean
}

const sources: Record<PulseLoaderPhase, string> = {
  session: workingUrl,
  history: idleUrl,
  operation: workingUrl,
}

export const PulseLoader: Component<Props> = (props) => (
  <div classList={{ 'pulse-loader': true, 'pulse-loader--compact': props.compact }}>
    <img src={sources[props.phase]} alt="" aria-hidden="true" />
    <Show when={props.label}>{(label) => <span>{label()}</span>}</Show>
  </div>
)
