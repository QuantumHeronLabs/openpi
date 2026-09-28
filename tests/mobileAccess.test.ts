import { describe, expect, it, vi } from 'vitest'
import { MobileAccessService } from '../electron/mobile/access'

const device = {
  deviceId: '11111111-1111-4111-8111-111111111111',
  displayName: 'Phone',
  scopes: ['threads:read'],
  revoked: false,
  lastSeenAt: null,
}

function setup() {
  let running = false
  const prefs = new Map<string, string>()
  const gateway = {
    start: vi.fn(async () => {
      running = true
    }),
    stop: vi.fn(() => {
      running = false
    }),
    isRunning: vi.fn(() => running),
    createPairing: vi.fn(async () => ({
      payload: JSON.stringify({
        type: 'openpi-mobile-pair',
        version: 1,
        hostId: '1111111111111111',
        endpoint: 'ws://100.64.1.2:8788/mobile/v1',
        ticket: 'a'.repeat(32),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      }),
      qrDataUrl: 'data:image/png;base64,abc',
    })),
    createPairingV2: vi.fn(async () => ({
      payload: JSON.stringify({
        type: 'openpi-mobile-pair',
        version: 2,
        hostId: '1111111111111111',
        endpoint: 'ws://100.64.1.2:8788/mobile/v2',
        ticket: 'a'.repeat(32),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      }),
      qrDataUrl: 'data:image/png;base64,abc',
    })),
    closeDevice: vi.fn(),
  }
  const store = { listDevices: vi.fn(() => [device]), revoke: vi.fn() }
  const clearWorkspaceStateForDevice = vi.fn()
  const removeEditorGrant = vi.fn()
  const resetEditorGrantKey = vi.fn()
  const service = new MobileAccessService({
    gateway,
    store,
    getPref: (key) => prefs.get(key) ?? null,
    setPref: (key, value) => prefs.set(key, value),
    listAddresses: () => ['100.64.1.2'],
    issueEditorGrant: vi.fn(),
    removeEditorGrant,
    resetEditorGrantKey,
    clearWorkspaceStateForDevice,
  })
  return {
    service,
    gateway,
    store,
    prefs,
    clearWorkspaceStateForDevice,
    removeEditorGrant,
    resetEditorGrantKey,
  }
}

describe('MobileAccessService', () => {
  it('requires a verified local Tailscale address and controls lifecycle', async () => {
    const { service, gateway, prefs } = setup()
    await expect(service.setSettings({ enabled: true, address: '192.168.1.20' })).rejects.toThrow(
      'verified local Tailscale'
    )
    const status = await service.setSettings({ enabled: true, address: '100.64.1.2' })
    expect(status.running).toBe(true)
    expect(gateway.start).toHaveBeenCalledWith('100.64.1.2', 8788)
    expect(prefs.get('mobile.enabled')).toBe('true')
    await service.setSettings({ enabled: false, address: '100.64.1.2' })
    expect(gateway.stop).toHaveBeenCalled()
    expect(prefs.get('mobile.enabled')).toBe('false')
  })

  it('returns only QR-safe pairing data and revokes devices', async () => {
    const { service, store, gateway, clearWorkspaceStateForDevice } = setup()
    await service.setSettings({ enabled: true, address: '100.64.1.2' })
    const pairing = await service.createPairing()
    expect(pairing.endpoint).toContain('/mobile/v1')
    expect(pairing.qrDataUrl).toMatch(/^data:image\//)
    expect(pairing.payload).toContain('openpi-mobile-pair')
    const status = service.revoke({ deviceId: device.deviceId })
    expect(store.revoke).toHaveBeenCalledWith(device.deviceId)
    expect(gateway.closeDevice).toHaveBeenCalledWith(device.deviceId)
    expect(clearWorkspaceStateForDevice).toHaveBeenCalledWith(device.deviceId)
    expect(status.devices[0]?.deviceId).toBe(device.deviceId)
    const v2 = await service.createPairing(2)
    expect(v2.endpoint).toContain('/mobile/v2')
    expect(gateway.createPairingV2).toHaveBeenCalled()
  })

  it('never issues editor access without an explicit Desktop confirmation callback', async () => {
    const { service } = setup()
    await expect(
      service.issueEditorGrant({ deviceId: device.deviceId, bundle: 'git_commit' })
    ).rejects.toThrow('was not granted')
  })

  it('clears staged workspace state for every editor-grant removal path', () => {
    const { service, clearWorkspaceStateForDevice, removeEditorGrant, resetEditorGrantKey } =
      setup()
    service.removeEditorGrant({ deviceId: device.deviceId })
    service.resetEditorGrantKey({ deviceId: device.deviceId })
    expect(removeEditorGrant).toHaveBeenCalledWith(device.deviceId)
    expect(resetEditorGrantKey).toHaveBeenCalledWith(device.deviceId)
    expect(clearWorkspaceStateForDevice).toHaveBeenCalledTimes(2)
    expect(clearWorkspaceStateForDevice).toHaveBeenLastCalledWith(device.deviceId)
  })
})
