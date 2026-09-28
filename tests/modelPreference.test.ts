import { describe, expect, it, vi } from 'vitest'
import {
  MODEL_PREFERENCE_KEY,
  readModelPreference,
  SELF_IMPROVEMENT_MODEL_PREFERENCE_KEY,
  saveModelPreference,
} from '../electron/session/modelPreference'

describe('model preference', () => {
  it('persists and restores an explicit model selection', () => {
    const values = new Map<string, string>()
    const store = {
      getPref: vi.fn((key: string) => values.get(key) ?? null),
      setPref: vi.fn((key: string, value: string) => values.set(key, value)),
    }

    saveModelPreference(store, { provider: 'openai-codex', modelId: 'gpt-5.6-terra' })

    expect(store.setPref).toHaveBeenCalledWith(
      MODEL_PREFERENCE_KEY,
      JSON.stringify({ provider: 'openai-codex', modelId: 'gpt-5.6-terra' })
    )
    expect(readModelPreference(store)).toEqual({
      provider: 'openai-codex',
      modelId: 'gpt-5.6-terra',
    })
  })

  it('ignores malformed or incomplete stored preferences', () => {
    const store = {
      getPref: vi.fn(() => '{"provider":"anthropic"}'),
      setPref: vi.fn(),
    }

    expect(readModelPreference(store)).toBeNull()
  })

  it('keeps the self-improvement override separate from the global selection', () => {
    const values = new Map<string, string>()
    const store = {
      getPref: vi.fn((key: string) => values.get(key) ?? null),
      setPref: vi.fn((key: string, value: string) => values.set(key, value)),
    }

    saveModelPreference(store, { provider: 'openai-codex', modelId: 'gpt-5.6-terra' })
    saveModelPreference(
      store,
      { provider: 'openai-codex', modelId: 'gpt-5.6-frontier' },
      SELF_IMPROVEMENT_MODEL_PREFERENCE_KEY
    )

    expect(readModelPreference(store)).toMatchObject({ modelId: 'gpt-5.6-terra' })
    expect(readModelPreference(store, SELF_IMPROVEMENT_MODEL_PREFERENCE_KEY)).toMatchObject({
      modelId: 'gpt-5.6-frontier',
    })
  })
})
