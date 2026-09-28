import type { Component } from 'solid-js'
import errorUrl from '../../assets/signal/runtime/pulse-error.png?url'
import successUrl from '../../assets/signal/runtime/pulse-idle.png?url'
import blockedUrl from '../../assets/signal/runtime/pulse-needs-input.png?url'
import warningUrl from '../../assets/signal/runtime/pulse-needs-input.png?url'
import reviewUrl from '../../assets/signal/runtime/pulse-review.png?url'

export type StatusMarkKind = 'success' | 'review' | 'blocked' | 'warning' | 'error'

interface StatusMarkProps {
  kind: StatusMarkKind
  decorative?: boolean
}

const sources: Record<StatusMarkKind, string> = {
  success: successUrl,
  review: reviewUrl,
  blocked: blockedUrl,
  warning: warningUrl,
  error: errorUrl,
}

export const StatusMark: Component<StatusMarkProps> = (props) => (
  <img
    class="pulse-status-mark"
    data-kind={props.kind}
    src={sources[props.kind]}
    alt={props.decorative ? '' : `${props.kind} status`}
    aria-hidden={props.decorative ? 'true' : undefined}
  />
)
