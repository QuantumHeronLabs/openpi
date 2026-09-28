import { z } from 'zod'

export const MODEL_PREFERENCE_KEY = 'model.preferred'
export const SELF_IMPROVEMENT_MODEL_PREFERENCE_KEY = 'model.self-improvement'

export const modelPreferenceSchema = z
  .object({
    provider: z.string().trim().min(1).max(200),
    modelId: z.string().trim().min(1).max(300),
  })
  .strict()

export type ModelPreference = z.infer<typeof modelPreferenceSchema>

export interface ModelPreferenceStore {
  getPref(key: string): string | null
  setPref(key: string, value: string): void
}

export function readModelPreference(
  store: ModelPreferenceStore | null,
  key = MODEL_PREFERENCE_KEY
): ModelPreference | null {
  if (!store) return null
  const raw = store.getPref(key)
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    return modelPreferenceSchema.parse(parsed)
  } catch {
    return null
  }
}

export function saveModelPreference(
  store: ModelPreferenceStore | null,
  preference: ModelPreference,
  key = MODEL_PREFERENCE_KEY
): void {
  if (!store) return
  const valid = modelPreferenceSchema.parse(preference)
  store.setPref(key, JSON.stringify(valid))
}
