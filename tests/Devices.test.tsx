import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library'
import { createSignal } from 'solid-js'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Devices } from '../src/components/customizations/Devices'
import type { MobileAccessDevice } from '../src/lib/mobileAccess'

const device: MobileAccessDevice = {
  deviceId: '11111111-1111-4111-8111-111111111111',
  displayName: 'Pixel',
  revoked: false,
  lastSeenAt: null,
  editorScopes: [],
}

afterEach(() => cleanup())

function renderDevices(onGrant = vi.fn()) {
  render(() => (
    <Devices
      busy={false}
      devices={[device]}
      onGrant={onGrant}
      onRemove={vi.fn()}
      onReset={vi.fn()}
      onRevoke={vi.fn()}
    />
  ))
  return onGrant
}

describe('Devices', () => {
  it('defaults new access offers to the read-only editor and Git-review bundle', async () => {
    const onGrant = renderDevices()

    await fireEvent.click(screen.getByRole('button', { name: 'Offer selected access' }))

    expect(onGrant).toHaveBeenCalledWith(device.deviceId, 'editor_read')
  })

  it('exposes every Desktop-owned grant bundle and sends the selected one', async () => {
    const onGrant = renderDevices()
    const level = screen.getByRole('combobox', { name: 'Access level for Pixel' })

    expect(screen.getAllByRole('option').map((option) => option.getAttribute('value'))).toEqual([
      'editor_read',
      'editor_write',
      'git_stage',
      'git_commit',
      'git_push',
      'agent_tools',
    ])
    expect(screen.getByRole('option', { name: 'Read-only files and Git review' })).toBeTruthy()
    expect(screen.getByRole('option', { name: 'Edit files' })).toBeTruthy()
    expect(screen.getByRole('option', { name: 'Edit and stage changes' })).toBeTruthy()
    expect(screen.getByRole('option', { name: 'Edit, stage, and commit changes' })).toBeTruthy()
    expect(
      screen.getByRole('option', { name: 'Edit, commit, and request non-force pushes' })
    ).toBeTruthy()
    expect(
      screen.getByRole('option', { name: 'Agent edit, validate, commit, and request pushes' })
    ).toBeTruthy()

    await fireEvent.change(level, { target: { value: 'git_stage' } })
    await fireEvent.click(screen.getByRole('button', { name: 'Offer selected access' }))

    expect(onGrant).toHaveBeenCalledWith(device.deviceId, 'git_stage')
  })

  it('preserves an in-progress selection when a status refresh replaces device objects', async () => {
    const onGrant = vi.fn()
    const [devices, setDevices] = createSignal([device])
    render(() => (
      <Devices
        busy={false}
        devices={devices()}
        onGrant={onGrant}
        onRemove={vi.fn()}
        onReset={vi.fn()}
        onRevoke={vi.fn()}
      />
    ))
    const level = screen.getByRole('combobox', { name: 'Access level for Pixel' })

    await fireEvent.change(level, { target: { value: 'git_push' } })
    setDevices([{ ...device, lastSeenAt: '2026-08-14T02:00:00.000Z' }])

    expect(
      (screen.getByRole('combobox', { name: 'Access level for Pixel' }) as HTMLSelectElement).value
    ).toBe('git_push')
    await fireEvent.click(screen.getByRole('button', { name: 'Offer selected access' }))
    expect(onGrant).toHaveBeenCalledWith(device.deviceId, 'git_push')
  })

  it('shows the effective existing grant until the owner chooses a different offer', () => {
    render(() => (
      <Devices
        busy={false}
        devices={[
          {
            ...device,
            editorScopes: [
              'workspace:read',
              'workspace:write',
              'git:read',
              'git:stage',
              'git:commit',
              'git:push',
              'approvals:v2',
            ],
          },
        ]}
        onGrant={vi.fn()}
        onRemove={vi.fn()}
        onReset={vi.fn()}
        onRevoke={vi.fn()}
      />
    ))

    expect(
      (screen.getByRole('combobox', { name: 'Access level for Pixel' }) as HTMLSelectElement).value
    ).toBe('git_push')
  })

  it('shows an existing agent-tooling grant as the effective access level', () => {
    render(() => (
      <Devices
        busy={false}
        devices={[{ ...device, editorScopes: ['workspace:read', 'agent:tools'] }]}
        onGrant={vi.fn()}
        onRemove={vi.fn()}
        onReset={vi.fn()}
        onRevoke={vi.fn()}
      />
    ))

    expect(
      (screen.getByRole('combobox', { name: 'Access level for Pixel' }) as HTMLSelectElement).value
    ).toBe('agent_tools')
  })
})
