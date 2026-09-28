import type { CompanionProjectView } from '../../lib/companionView'
import { PulseArtwork, pulseState } from './PulseArtwork'

export function PulseBadge(props: { view: CompanionProjectView | undefined }) {
  const state = () => pulseState(props.view)
  return (
    <span class="pulse-badge" title={`Project Pulse: ${state()}`}>
      <PulseArtwork state={state()} decorative compact />
    </span>
  )
}
