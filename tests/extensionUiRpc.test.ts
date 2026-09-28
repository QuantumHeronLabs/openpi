import { describe, expect, it, vi } from 'vitest'
import { createOpenPiExtensionUIContext } from '../electron/pi/extensionUiRpc'

describe('extension RPC UI context', () => {
  it('provides a complete plain-text theme to headless extensions', () => {
    const context = createOpenPiExtensionUIContext({
      sessionEvent: vi.fn(),
      postExtensionUiRequest: vi.fn(),
    })

    expect(context.theme.fg('accent', 'OpenPi')).toBe('OpenPi')
    expect(context.theme.bg('selectedBg', 'selected')).toBe('selected')
    expect(context.theme.bold('strong')).toBe('strong')
    expect(context.theme.italic('emphasis')).toBe('emphasis')
  })
})
