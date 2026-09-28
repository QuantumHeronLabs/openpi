import { createSignal, For, Show } from 'solid-js'
import type { MobileEditorGrantBundle } from '../../lib/mobile/v2Scopes'
import type { MobileAccessDevice } from '../../lib/mobileAccess'

interface DevicesProps {
  busy: boolean
  devices: MobileAccessDevice[]
  onGrant: (deviceId: string, bundle: MobileEditorGrantBundle) => void
  onRemove: (deviceId: string) => void
  onReset: (deviceId: string) => void
  onRevoke: (deviceId: string) => void
}

interface EditorGrantOption {
  value: MobileEditorGrantBundle
  label: string
}

const editorGrantOptions = [
  { value: 'editor_read', label: 'Read-only files and Git review' },
  { value: 'editor_write', label: 'Edit files' },
  { value: 'git_stage', label: 'Edit and stage changes' },
  { value: 'git_commit', label: 'Edit, stage, and commit changes' },
  { value: 'git_push', label: 'Edit, commit, and request non-force pushes' },
  { value: 'agent_tools', label: 'Agent edit, validate, commit, and request pushes' },
] as const satisfies readonly EditorGrantOption[]

function grantBundleFromValue(value: string): MobileEditorGrantBundle {
  return editorGrantOptions.find((option) => option.value === value)?.value ?? 'editor_read'
}

function currentGrantBundle(device: MobileAccessDevice): MobileEditorGrantBundle {
  const scopes = new Set(device.editorScopes)
  if (scopes.has('agent:tools')) return 'agent_tools'
  if (scopes.has('git:push')) return 'git_push'
  if (scopes.has('git:commit')) return 'git_commit'
  if (scopes.has('git:stage')) return 'git_stage'
  if (scopes.has('workspace:write')) return 'editor_write'
  return 'editor_read'
}

function describeTime(value: string | null): string {
  if (!value) return 'Never seen'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? 'Unknown' : `Last seen ${date.toLocaleString()}`
}

interface DeviceActionsProps {
  busy: boolean
  bundle: MobileEditorGrantBundle
  device: MobileAccessDevice
  onBundleChange: (bundle: MobileEditorGrantBundle) => void
  onGrant: (deviceId: string, bundle: MobileEditorGrantBundle) => void
  onRemove: (deviceId: string) => void
  onReset: (deviceId: string) => void
  onRevoke: (deviceId: string) => void
}

function DeviceActions(props: DeviceActionsProps) {
  const noteId = `mobile-access-${props.device.deviceId}`

  return (
    <div class="osp-row-right osp-row-right-actions">
      <Show when={!props.device.revoked}>
        <select
          aria-describedby={noteId}
          aria-label={`Access level for ${props.device.displayName}`}
          disabled={props.busy}
          onChange={(event) =>
            props.onBundleChange(grantBundleFromValue(event.currentTarget.value))
          }
          value={props.bundle}
        >
          <For each={editorGrantOptions}>
            {(option) => <option value={option.value}>{option.label}</option>}
          </For>
        </select>
        <button
          type="button"
          class="osp-action-btn"
          disabled={props.busy}
          onClick={() => props.onGrant(props.device.deviceId, props.bundle)}
        >
          Offer selected access
        </button>
        <Show when={props.device.editorScopes.length > 0}>
          <button
            type="button"
            class="osp-action-btn"
            disabled={props.busy}
            onClick={() => props.onRemove(props.device.deviceId)}
          >
            Remove editor access
          </button>
        </Show>
        <button
          type="button"
          class="osp-action-btn"
          disabled={props.busy}
          onClick={() => props.onReset(props.device.deviceId)}
        >
          Reset editor key
        </button>
        <button
          type="button"
          class="osp-action-btn"
          disabled={props.busy}
          onClick={() => props.onRevoke(props.device.deviceId)}
        >
          Revoke
        </button>
      </Show>
    </div>
  )
}

/** Desktop-owned editor-grant controls for existing paired devices. */
export function Devices(props: DevicesProps) {
  const [drafts, setDrafts] = createSignal<Record<string, MobileEditorGrantBundle>>({})
  const selectedBundle = (device: MobileAccessDevice) =>
    drafts()[device.deviceId] ?? currentGrantBundle(device)
  const setSelectedBundle = (deviceId: string, bundle: MobileEditorGrantBundle) =>
    setDrafts((current) => ({ ...current, [deviceId]: bundle }))

  return (
    <>
      <div class="osp-row">
        <div class="osp-row-left">
          <div class="osp-row-name">Paired devices</div>
          <div class="osp-row-desc">Revoking disconnects the device immediately.</div>
        </div>
      </div>
      <For each={props.devices}>
        {(device) => (
          <div class="osp-row">
            <div class="osp-row-left">
              <div class="osp-row-name">{device.displayName}</div>
              <div class="osp-row-desc">
                {device.revoked
                  ? 'Revoked'
                  : device.editorScopes.length > 0
                    ? `Editor scopes: ${device.editorScopes.join(', ')}`
                    : describeTime(device.lastSeenAt)}
              </div>
              <Show when={!device.revoked}>
                <div id={`mobile-access-${device.deviceId}`} class="osp-row-desc">
                  Choose the minimum access needed. New offers add access; remove access to reduce
                  it.
                </div>
              </Show>
            </div>
            <DeviceActions
              busy={props.busy}
              bundle={selectedBundle(device)}
              device={device}
              onBundleChange={(bundle) => setSelectedBundle(device.deviceId, bundle)}
              onGrant={props.onGrant}
              onRemove={props.onRemove}
              onReset={props.onReset}
              onRevoke={props.onRevoke}
            />
          </div>
        )}
      </For>
    </>
  )
}
