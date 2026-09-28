import type { MobileControlState, MobileUsageSummary } from '../../src/lib/mobile/v2Types'

export interface MobileOverviewScopeFields {
  attentionCount: number
  usageSummary: MobileUsageSummary
  controlState: MobileControlState
}

/**
 * Keep optional cockpit projections aligned with the device scopes granted at
 * pairing time. Request authorization still happens at the gateway boundary;
 * this prevents a read-capable device from receiving extra summaries bundled
 * inside cockpit.overview.
 */
export function projectMobileOverviewScopes(
  scopes: readonly string[],
  fields: MobileOverviewScopeFields
): {
  attentionCount?: number
  usageSummary?: MobileUsageSummary
  controlState?: MobileControlState
} {
  return {
    ...(scopes.includes('attention:read') ? { attentionCount: fields.attentionCount } : {}),
    ...(scopes.includes('usage:read') ? { usageSummary: fields.usageSummary } : {}),
    ...(scopes.includes('control:pause') ? { controlState: fields.controlState } : {}),
  }
}

export function canReadMobileControl(scopes: readonly string[]): boolean {
  return scopes.includes('control:pause')
}
