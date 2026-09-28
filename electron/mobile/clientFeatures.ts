/** Compatibility hints are connection-local and never expand stored device scopes. */
export const mobileClientFeatureValues = [
  'workspace_save_v1',
  'git_stage_v1',
  'git_commit_v1',
  'git_push_v1',
  'factory_read_v1',
  'service_links_v1',
] as const
export type MobileClientFeature = (typeof mobileClientFeatureValues)[number]

const MAX_CLIENT_FEATURES = 16
const MAX_CLIENT_FEATURE_LENGTH = 64

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isKnownClientFeature(value: string): value is MobileClientFeature {
  return (
    value === 'workspace_save_v1' ||
    value === 'git_stage_v1' ||
    value === 'git_commit_v1' ||
    value === 'git_push_v1' ||
    value === 'factory_read_v1' ||
    value === 'service_links_v1'
  )
}

/**
 * Auth stays deliberately permissive for old and future clients. Malformed or
 * oversized feature lists simply negotiate no optional connection features.
 */
export function parseMobileClientFeatures(
  raw: unknown,
  protocolVersion: 1 | 2
): readonly MobileClientFeature[] {
  if (protocolVersion !== 2 || !isRecord(raw) || (raw.kind !== 'auth' && raw.kind !== 'pair.begin'))
    return []
  const values = raw.clientFeatures
  if (!Array.isArray(values) || values.length > MAX_CLIENT_FEATURES) return []
  const known = values.filter(
    (value): value is string =>
      typeof value === 'string' && value.length <= MAX_CLIENT_FEATURE_LENGTH
  )
  if (known.length !== values.length) return []
  return [...new Set(known.filter(isKnownClientFeature))]
}

export function hasMobileClientFeature(
  features: readonly MobileClientFeature[],
  feature: MobileClientFeature
): boolean {
  return features.includes(feature)
}
