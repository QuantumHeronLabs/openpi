import { createSignal, onCleanup, onMount } from 'solid-js'
import darkUrl from '../assets/signal/runtime/app-mark-dark.png?url'
import lightUrl from '../assets/signal/runtime/app-mark-light.png?url'

export function SignalMark(props: { class?: string; decorative?: boolean }) {
  const [scheme, setScheme] = createSignal(document.documentElement.dataset.theme ?? 'dark')
  onMount(() => {
    const sync = () => setScheme(document.documentElement.dataset.theme ?? 'dark')
    const observer = new MutationObserver(sync)
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    })
    onCleanup(() => observer.disconnect())
  })
  return (
    <img
      class={props.class}
      src={scheme() === 'light' ? lightUrl : darkUrl}
      alt={props.decorative ? '' : 'OpenPi'}
      aria-hidden={props.decorative ? 'true' : undefined}
    />
  )
}
