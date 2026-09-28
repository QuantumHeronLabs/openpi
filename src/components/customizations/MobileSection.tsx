import { createSignal, For, onCleanup, onMount, Show } from 'solid-js'
import type { MobileEditorGrantBundle } from '../../lib/mobile/v2Scopes'
import type { MobileAccessPairing, MobileAccessStatus } from '../../lib/mobileAccess'
import { Devices } from './Devices'
import { MobileApprovals } from './MobileApprovals'

interface MobileSectionProps {
  onError: (message: string) => void
}

export function MobileSection(props: MobileSectionProps) {
  const [status, setStatus] = createSignal<MobileAccessStatus | null>(null)
  const [pairing, setPairing] = createSignal<MobileAccessPairing | null>(null)
  const [pairingCopied, setPairingCopied] = createSignal(false)
  const [busy, setBusy] = createSignal(false)
  const [selectedAddress, setSelectedAddress] = createSignal('')

  const load = async () => {
    try {
      const next = await window.openpi.mobileAccess.getStatus()
      setStatus(next)
      setSelectedAddress(next.address ?? next.addresses[0] ?? '')
    } catch (error) {
      props.onError(error instanceof Error ? error.message : 'Mobile Access is unavailable.')
    }
  }

  const refresh = async () => {
    try {
      setStatus(await window.openpi.mobileAccess.getStatus())
    } catch {
      // The initial load reports availability errors. Periodic refresh remains quiet during shutdown.
    }
  }

  onMount(() => {
    void load()
    const refreshTimer = window.setInterval(() => void refresh(), 5_000)
    onCleanup(() => window.clearInterval(refreshTimer))
  })

  const setEnabled = async (enabled: boolean) => {
    setBusy(true)
    try {
      const next = await window.openpi.mobileAccess.setSettings({
        enabled,
        address: selectedAddress() || null,
      })
      setStatus(next)
      setPairing(null)
    } catch (error) {
      props.onError(error instanceof Error ? error.message : 'Could not update Mobile Access.')
      await load()
    } finally {
      setBusy(false)
    }
  }
  const pair = async (version: 1 | 2) => {
    setBusy(true)
    setPairingCopied(false)
    try {
      setPairing(await window.openpi.mobileAccess.createPairing({ version }))
    } catch (error) {
      props.onError(error instanceof Error ? error.message : 'Could not create pairing code.')
    } finally {
      setBusy(false)
    }
  }
  const copyPairingText = async (payload: string) => {
    try {
      await navigator.clipboard.writeText(payload)
      setPairingCopied(true)
    } catch (error) {
      props.onError(error instanceof Error ? error.message : 'Could not copy pairing text.')
    }
  }
  const updateStatus = async (action: () => Promise<MobileAccessStatus>, fallback: string) => {
    setBusy(true)
    try {
      setStatus(await action())
    } catch (error) {
      props.onError(error instanceof Error ? error.message : fallback)
    } finally {
      setBusy(false)
    }
  }
  const revoke = (deviceId: string) =>
    updateStatus(() => window.openpi.mobileAccess.revoke(deviceId), 'Could not revoke device.')
  const grantEditorAccess = (deviceId: string, bundle: MobileEditorGrantBundle) =>
    updateStatus(
      () => window.openpi.mobileAccess.issueEditorGrant({ deviceId, bundle }),
      'Could not offer editor access.'
    )
  const removeEditorAccess = (deviceId: string) =>
    updateStatus(
      () => window.openpi.mobileAccess.removeEditorGrant(deviceId),
      'Could not remove editor access.'
    )
  const resetEditorKey = (deviceId: string) =>
    updateStatus(
      () => window.openpi.mobileAccess.resetEditorGrantKey(deviceId),
      'Could not reset the editor key.'
    )

  return (
    <section class="osp-section">
      <div class="osp-section-head">
        <div>
          <div class="osp-section-title">Mobile Access</div>
          <div class="osp-section-desc">
            Pair a phone to observe this running desktop over Tailscale.
          </div>
        </div>
        <Show when={status()}>
          {(current) => <span class="osp-muted">{current().running ? 'Running' : 'Stopped'}</span>}
        </Show>
      </div>
      <div class="osp-row">
        <div class="osp-row-left">
          <div class="osp-row-name">Enable gateway</div>
          <div class="osp-row-desc">Only verified local Tailscale addresses are available.</div>
        </div>
        <div class="osp-row-right">
          <input
            type="checkbox"
            checked={status()?.enabled ?? false}
            disabled={busy() || !(status()?.addresses.length ?? 0)}
            onChange={(event) => void setEnabled(event.currentTarget.checked)}
          />
        </div>
      </div>
      <Show when={status()}>
        {(current) => (
          <>
            <div class="osp-row">
              <div class="osp-row-left">
                <div class="osp-row-name">Tailscale address</div>
                <div class="osp-row-desc">Fixed private port {current().port}.</div>
              </div>
              <div class="osp-row-right">
                <select
                  value={selectedAddress()}
                  disabled={busy() || current().enabled}
                  onChange={(event) => setSelectedAddress(event.currentTarget.value)}
                >
                  <option value="">Select address</option>
                  <For each={current().addresses}>
                    {(address) => <option value={address}>{address}</option>}
                  </For>
                </select>
              </div>
            </div>
            <div class="osp-row">
              <div class="osp-row-left">
                <div class="osp-row-name">Pairing</div>
                <div class="osp-row-desc">The QR code expires quickly and is single-use.</div>
              </div>
              <div class="osp-row-right osp-row-right-actions">
                <button
                  type="button"
                  class="osp-action-btn"
                  disabled={busy() || !current().running}
                  onClick={() => void pair(1)}
                >
                  Generate QR
                </button>
                <button
                  type="button"
                  class="osp-action-btn"
                  disabled={busy() || !current().running}
                  onClick={() => void pair(2)}
                >
                  Generate v2 QR
                </button>
              </div>
            </div>
            <Show when={pairing()}>
              {(code) => (
                <div class="osp-mobile-pairing">
                  <img
                    alt="OpenPi mobile pairing QR code"
                    src={code().qrDataUrl}
                    width="220"
                    height="220"
                  />
                  <div>Expires {new Date(code().expiresAt).toLocaleTimeString()}</div>
                  <div class="osp-row-right-actions osp-mobile-pairing-actions">
                    <button
                      type="button"
                      class="osp-action-btn"
                      onClick={() => void copyPairingText(code().payload)}
                    >
                      Copy pairing text
                    </button>
                    <Show when={pairingCopied()}>
                      <span class="osp-muted">Copied</span>
                    </Show>
                  </div>
                  <label class="osp-mobile-pairing-label" for="mobile-pairing-text">
                    Manual pairing text
                  </label>
                  <textarea
                    id="mobile-pairing-text"
                    aria-label="OpenPi mobile pairing text"
                    readOnly
                    rows="4"
                    value={code().payload}
                  />
                </div>
              )}
            </Show>
            <Show when={current().lastError}>
              {(message) => <div class="osp-update-output">Gateway error: {message()}</div>}
            </Show>
            <MobileApprovals onError={props.onError} />
            <Devices
              busy={busy()}
              devices={current().devices}
              onGrant={(deviceId, bundle) => void grantEditorAccess(deviceId, bundle)}
              onRemove={(deviceId) => void removeEditorAccess(deviceId)}
              onReset={(deviceId) => void resetEditorKey(deviceId)}
              onRevoke={(deviceId) => void revoke(deviceId)}
            />
          </>
        )}
      </Show>
    </section>
  )
}
