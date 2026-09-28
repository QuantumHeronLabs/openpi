import { fireEvent, render } from '@solidjs/testing-library'
import { describe, expect, it, vi } from 'vitest'
import { WorkspaceTrustSection } from '../src/components/customizations/WorkspaceTrustSection'

describe('WorkspaceTrustSection', () => {
  it('offers trust for an untrusted workspace', async () => {
    const onSetTrust = vi.fn()
    const view = render(() => (
      <WorkspaceTrustSection cwd="C:/repo" trusted={false} onSetTrust={onSetTrust} />
    ))
    expect(view.getByText('Workspace is untrusted')).toBeTruthy()
    await fireEvent.click(view.getByRole('button', { name: 'Trust workspace' }))
    expect(onSetTrust).toHaveBeenCalledWith(true)
  })

  it('offers revoke and does not expose trust for a trusted workspace', async () => {
    const onSetTrust = vi.fn()
    const view = render(() => (
      <WorkspaceTrustSection cwd="C:/repo" trusted={true} onSetTrust={onSetTrust} />
    ))
    expect(view.getByText('Workspace is trusted')).toBeTruthy()
    expect(view.queryByRole('button', { name: 'Trust workspace' })).toBeNull()
    await fireEvent.click(view.getByRole('button', { name: 'Revoke trust' }))
    expect(onSetTrust).toHaveBeenCalledWith(false)
  })
})
