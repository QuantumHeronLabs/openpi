import type { MobileVisibleSurface } from '../../src/lib/mobile/v2Scopes'

/** Android refreshes this evidence while foregrounded; stale sockets are not visible. */
export const MOBILE_PRESENCE_TTL_MS = 30_000

/** Process-local evidence of the sanitized surface currently visible on a device. */
export interface MobilePresence {
  /** Server-generated ID for the authenticated WebSocket that supplied this evidence. */
  connectionId: string
  projectId: string
  threadId: string | null
  surface: MobileVisibleSurface
  sequence: number
  updatedAt: number
}

export function isFreshMobilePresence(presence: MobilePresence, now = Date.now()): boolean {
  return now - presence.updatedAt >= 0 && now - presence.updatedAt <= MOBILE_PRESENCE_TTL_MS
}

export function hasSameVisibleContext(
  presence: MobilePresence | null,
  context: Pick<MobilePresence, 'projectId' | 'threadId' | 'surface'>
): boolean {
  return (
    presence?.projectId === context.projectId &&
    presence.threadId === context.threadId &&
    presence.surface === context.surface
  )
}
