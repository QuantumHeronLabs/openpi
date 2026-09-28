import { cleanup, fireEvent, render, screen, waitFor } from '@solidjs/testing-library'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MobileSection } from '../src/components/customizations/MobileSection'
import type { MobileAccessStatus } from '../src/lib/mobileAccess'

const deviceId = '11111111-1111-4111-8111-111111111111'
const status: MobileAccessStatus = {
  enabled: true,
  running: true,
  address: '100.64.0.1',
  addresses: ['100.64.0.1'],
  port: 8788,
  lastError: null,
  devices: [
    {
      deviceId,
      displayName: 'Pixel',
      revoked: false,
      lastSeenAt: null,
      editorScopes: [],
    },
  ],
}

afterEach(() => {
  cleanup()
  Reflect.deleteProperty(window, 'openpi')
})

describe('MobileSection', () => {
  it('passes the chosen least-privilege grant bundle to the Desktop API', async () => {
    const issueEditorGrant = vi.fn().mockResolvedValue(status)
    Object.defineProperty(window, 'openpi', {
      configurable: true,
      value: {
        mobileAccess: {
          getStatus: vi.fn().mockResolvedValue(status),
          issueEditorGrant,
        },
        mobileApprovals: {
          list: vi.fn().mockResolvedValue([]),
        },
      },
    })

    render(() => <MobileSection onError={vi.fn()} />)

    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: 'Access level for Pixel' })).toBeTruthy()
    })
    await fireEvent.change(screen.getByRole('combobox', { name: 'Access level for Pixel' }), {
      target: { value: 'editor_write' },
    })
    await fireEvent.click(screen.getByRole('button', { name: 'Offer selected access' }))

    await waitFor(() => {
      expect(issueEditorGrant).toHaveBeenCalledWith({ deviceId, bundle: 'editor_write' })
    })
  })
})
