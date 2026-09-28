import { deterministicGatewayError } from './gatewayError'
import { hasSameVisibleContext, isFreshMobilePresence, type MobilePresence } from './presence'
import type { MobileProjectRef, MobileThreadRef } from './store'

export interface MobilePresenceClient {
  connectionId: string
  device: { deviceId: string }
  presence?: MobilePresence | null
}

export interface MobilePresenceUpdate {
  projectId: string
  threadId: string | null
  surface: MobilePresence['surface']
  sequence: number
}

interface MobilePresenceDeps {
  listProjects: () => MobileProjectRef[]
  listThreads: (projectId: string) => MobileThreadRef[]
  onChanged?: (deviceId: string, connectionId: string, presence: MobilePresence | null) => void
}

/** Keeps connection-scoped, expiring Android visibility evidence out of the gateway transport. */
export class MobilePresenceRegistry {
  constructor(private readonly deps: MobilePresenceDeps) {}

  forConnection(
    clients: Iterable<MobilePresenceClient>,
    deviceId: string,
    connectionId: string
  ): MobilePresence | null {
    this.expire(clients)
    for (const client of clients) {
      if (
        client.device.deviceId === deviceId &&
        client.connectionId === connectionId &&
        client.presence
      )
        return { ...client.presence }
    }
    return null
  }

  update(client: MobilePresenceClient, payload: MobilePresenceUpdate): { ok: true } {
    if (!this.deps.listProjects().some((project) => project.projectId === payload.projectId))
      throw deterministicGatewayError('thread_unavailable', 'This project is no longer available.')
    if (
      payload.threadId &&
      !this.deps
        .listThreads(payload.projectId)
        .some((thread) => thread.threadId === payload.threadId)
    )
      throw deterministicGatewayError('thread_unavailable', 'This chat is no longer available.')
    if (client.presence && payload.sequence <= client.presence.sequence)
      throw deterministicGatewayError('invalid_request', 'Mobile visibility heartbeat is stale.')
    const next: MobilePresence = {
      ...payload,
      connectionId: client.connectionId,
      updatedAt: Date.now(),
    }
    const changed = !hasSameVisibleContext(client.presence ?? null, next)
    client.presence = next
    if (changed) this.deps.onChanged?.(client.device.deviceId, client.connectionId, next)
    return { ok: true }
  }

  clear(client: MobilePresenceClient): { ok: true } {
    if (!client.presence) return { ok: true }
    client.presence = null
    this.deps.onChanged?.(client.device.deviceId, client.connectionId, null)
    return { ok: true }
  }

  expire(clients: Iterable<MobilePresenceClient>, now = Date.now()): void {
    for (const client of clients) {
      if (client.presence && !isFreshMobilePresence(client.presence, now)) this.clear(client)
    }
  }
}
