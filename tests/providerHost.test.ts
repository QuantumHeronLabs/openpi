import { beforeEach, describe, expect, it, vi } from 'vitest'
import { IPC } from '../src/lib/ipc'

type IpcHandler = (event: unknown, raw?: unknown) => unknown

const handlers = new Map<string, IpcHandler>()
const { applyThreadModelSelection, request } = vi.hoisted(() => ({
  applyThreadModelSelection: vi.fn(),
  request: vi.fn(),
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: vi.fn((channel: string, handler: IpcHandler) => handlers.set(channel, handler)),
  },
}))

vi.mock('../electron/session/sessionHost', () => ({
  applyThreadModelSelection,
  createRequestId: vi.fn(() => 'model-request'),
  getPiSidecarHost: vi.fn(() => null),
  getSessionState: vi.fn(() => ({ threadId: 'thread-1' })),
  requirePiSidecar: vi.fn(() => ({ request })),
}))

import { registerProviderHandlers } from '../electron/pi/providerHost'

describe('provider model selection', () => {
  beforeEach(() => {
    handlers.clear()
    request.mockReset()
    applyThreadModelSelection.mockReset()
  })

  it('projects an accepted model back into the active Desktop thread', async () => {
    const model = {
      id: 'gpt-5.6-terra',
      name: 'GPT-5.6 Terra',
      provider: 'openai-codex',
      reasoning: true,
      contextWindow: 200_000,
    }
    request.mockResolvedValue({ type: 'model_set_result', ok: true, model })
    registerProviderHandlers({
      getSessionIndex: () => ({ getPref: vi.fn(), setPref: vi.fn() }),
    })
    const setModel = handlers.get(IPC.SET_MODEL)
    if (!setModel) throw new Error('Expected SET_MODEL handler')

    await setModel({}, { provider: model.provider, modelId: model.id })

    expect(applyThreadModelSelection).toHaveBeenCalledWith('thread-1', model)
  })

  it('persists the preference only after Pi accepts the explicit model', async () => {
    request.mockResolvedValue({ type: 'model_set_result', ok: true })
    const setPref = vi.fn()
    registerProviderHandlers({
      getSessionIndex: () => ({
        getPref: vi.fn(),
        setPref,
      }),
    })
    const setModel = handlers.get(IPC.SET_MODEL)
    if (!setModel) throw new Error('Expected SET_MODEL handler')

    await setModel({}, { provider: 'openai-codex', modelId: 'gpt-5.6-terra' })

    expect(setPref).toHaveBeenCalledWith(
      'model.preferred',
      JSON.stringify({ provider: 'openai-codex', modelId: 'gpt-5.6-terra' })
    )
  })

  it('does not replace the preference when Pi rejects a model', async () => {
    request.mockResolvedValue({
      type: 'model_set_result',
      ok: false,
      message: 'Unavailable',
    })
    const setPref = vi.fn()
    registerProviderHandlers({
      getSessionIndex: () => ({
        getPref: vi.fn(),
        setPref,
      }),
    })
    const setModel = handlers.get(IPC.SET_MODEL)
    if (!setModel) throw new Error('Expected SET_MODEL handler')

    await expect(
      setModel({}, { provider: 'anthropic', modelId: 'claude-opus-4-8' })
    ).rejects.toThrow('Unavailable')
    expect(setPref).not.toHaveBeenCalled()
  })
})
