import type { Component } from 'solid-js'
import errorUrl from '../../assets/signal/runtime/pulse-error.png?url'
import idleUrl from '../../assets/signal/runtime/pulse-idle.png?url'
import inputUrl from '../../assets/signal/runtime/pulse-needs-input.png?url'
import reviewUrl from '../../assets/signal/runtime/pulse-review.png?url'
import workingUrl from '../../assets/signal/runtime/pulse-working.png?url'
import type { CompanionProjectView } from '../../lib/companionView'

export type PulseState = 'idle' | 'working' | 'input' | 'review' | 'error'

const sources: Record<PulseState, string> = {
  idle: idleUrl,
  working: workingUrl,
  input: inputUrl,
  review: reviewUrl,
  error: errorUrl,
}

export function pulseState(view: CompanionProjectView | undefined): PulseState {
  const state = view?.state
  switch (state?.kind) {
    case 'active':
      return 'working'
    case 'blocked':
      return 'input'
    case 'review':
      return 'review'
    case 'error':
    case 'unknown':
      return 'error'
    case 'idle':
    case undefined:
      return 'idle'
    default: {
      const exhaustive: never = state
      return exhaustive
    }
  }
}

interface Props {
  state: PulseState
  compact?: boolean
  decorative?: boolean
  class?: string
}

export const PulseArtwork: Component<Props> = (props) => (
  <img
    class={`pulse-art${props.compact ? ' is-compact' : ''}${props.class ? ` ${props.class}` : ''}`}
    data-state={props.state}
    src={sources[props.state]}
    alt={props.decorative ? '' : `Project Pulse: ${props.state}`}
    aria-hidden={props.decorative ? 'true' : undefined}
  />
)
