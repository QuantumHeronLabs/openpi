import { cleanup, fireEvent, render, screen, waitFor } from '@solidjs/testing-library'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MobileApprovals } from '../src/components/customizations/MobileApprovals'

afterEach(() => {
  cleanup()
  Reflect.deleteProperty(window, 'openpi')
})

function mockApprovals(list: () => Promise<unknown>) {
  Object.defineProperty(window, 'openpi', {
    configurable: true,
    value: {
      mobileApprovals: {
        list,
        approve: vi.fn(),
        deny: vi.fn(),
      },
    },
  })
}

describe('MobileApprovals', () => {
  it('renders a retryable error instead of an empty approval queue when IPC fails', async () => {
    const list = vi
      .fn<() => Promise<unknown>>()
      .mockRejectedValueOnce(new Error('Approval IPC failed'))
      .mockResolvedValueOnce([])
    mockApprovals(list)

    render(() => <MobileApprovals onError={vi.fn()} />)

    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain('Approval IPC failed')
    })
    expect(screen.queryByText('No pending mobile approvals.')).toBeNull()

    await fireEvent.click(screen.getByRole('button', { name: 'Retry pending approvals' }))

    await waitFor(() => {
      expect(screen.getByText('No pending mobile approvals.')).toBeTruthy()
    })
  })
})
