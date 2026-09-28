import { createSignal, onCleanup, onMount } from 'solid-js'
import darkUrl from '../assets/signal/runtime/shell-dark.png?url'
import lightUrl from '../assets/signal/runtime/shell-light.png?url'

export function SignalAtmosphere() {
  const [scheme, setScheme] = createSignal(document.documentElement.dataset.theme ?? 'dark')
  onMount(() => {
    const sync = () => setScheme(document.documentElement.dataset.theme ?? 'dark')
    window.addEventListener('openpi:theme-changed', sync)
    const observer = new MutationObserver(sync)
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    })
    onCleanup(() => {
      window.removeEventListener('openpi:theme-changed', sync)
      observer.disconnect()
    })
  })
  return (
    <div class="signal-atmosphere" aria-hidden="true">
      <img src={scheme() === 'light' ? lightUrl : darkUrl} alt="" />
    </div>
  )
}
