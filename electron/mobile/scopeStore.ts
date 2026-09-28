import type Database from 'better-sqlite3'
import {
  type MobileOptionalScope,
  orderedOptionalMobileScopes,
} from '../../src/lib/mobile/v2Scopes'
import { isOptionalMobileScope } from './scopePolicy'
import type { MobileDevice } from './store'

interface DeviceRow {
  device_id: string
  display_name: string
  scopes_json: string
  last_seen_at: string | null
  revoked_at: string | null
}

export interface MobileScopeUpgradeKey {
  deviceId: string
  keyId: string
  publicKey: string
  registeredAt: string
}

/** Device-grant persistence kept separate from pairing credentials and threads. */
export class MobileScopeStore {
  constructor(private readonly db: Database.Database) {}

  getDevice(deviceId: string): MobileDevice | null {
    const row = this.db
      .prepare(
        `select device_id, display_name, scopes_json, last_seen_at, revoked_at
         from mobile_devices where device_id = ?`
      )
      .get(deviceId) as DeviceRow | undefined
    return row ? toDevice(row) : null
  }

  registerKey(deviceId: string, keyId: string, publicKey: string): MobileScopeUpgradeKey {
    this.requireActive(deviceId)
    const registeredAt = new Date().toISOString()
    this.db
      .prepare(
        `insert into mobile_scope_upgrade_keys(device_id, key_id, public_key, registered_at)
         values (?, ?, ?, ?)
         on conflict(device_id) do update set key_id=excluded.key_id,
           public_key=excluded.public_key, registered_at=excluded.registered_at`
      )
      .run(deviceId, keyId.slice(0, 128), publicKey, registeredAt)
    return { deviceId, keyId: keyId.slice(0, 128), publicKey, registeredAt }
  }

  getKey(deviceId: string): MobileScopeUpgradeKey | null {
    const row = this.db
      .prepare(
        `select device_id, key_id, public_key, registered_at
         from mobile_scope_upgrade_keys where device_id = ?`
      )
      .get(deviceId) as
      | { device_id: string; key_id: string; public_key: string; registered_at: string }
      | undefined
    return row
      ? {
          deviceId: row.device_id,
          keyId: row.key_id,
          publicKey: row.public_key,
          registeredAt: row.registered_at,
        }
      : null
  }

  clearKey(deviceId: string): void {
    this.db.prepare('delete from mobile_scope_upgrade_keys where device_id = ?').run(deviceId)
  }

  grantOptionalScopes(deviceId: string, additions: readonly MobileOptionalScope[]): MobileDevice {
    const device = this.requireActive(deviceId)
    if (additions.length === 0 || additions.some((scope) => !isOptionalMobileScope(scope)))
      throw new Error('requested editor scopes are invalid')
    const scopes = [...new Set([...device.scopes, ...additions])]
    this.write(deviceId, scopes)
    return { ...device, scopes }
  }

  /** Removes only optional grants so future scope strings remain rollback-tolerant. */
  setOptionalScopes(deviceId: string, enabled: readonly MobileOptionalScope[]): MobileDevice {
    const device = this.requireActive(deviceId)
    if (enabled.some((scope) => !isOptionalMobileScope(scope)))
      throw new Error('requested editor scopes are invalid')
    const requested = new Set(enabled)
    const scopes = [
      ...device.scopes.filter((scope) => !isOptionalMobileScope(scope)),
      ...orderedOptionalMobileScopes(requested),
    ]
    this.write(deviceId, scopes)
    return { ...device, scopes }
  }

  private requireActive(deviceId: string): MobileDevice {
    const device = this.getDevice(deviceId)
    if (!device || device.revoked) throw new Error('device is unavailable')
    return device
  }

  private write(deviceId: string, scopes: readonly string[]): void {
    if (
      scopes.length > 64 ||
      scopes.some((scope) => !/^[a-z][a-z0-9_-]*:[a-z][a-z0-9_-]*$/.test(scope))
    )
      throw new Error('device scopes are invalid')
    const result = this.db
      .prepare(
        'update mobile_devices set scopes_json = ? where device_id = ? and revoked_at is null'
      )
      .run(JSON.stringify([...new Set(scopes)]), deviceId)
    if (result.changes !== 1) throw new Error('device is unavailable')
  }
}

function toDevice(row: DeviceRow): MobileDevice {
  let scopes: string[]
  try {
    const parsed: unknown = JSON.parse(row.scopes_json)
    if (!Array.isArray(parsed) || parsed.some((scope) => typeof scope !== 'string'))
      throw new Error('invalid device scopes')
    scopes = parsed
  } catch {
    throw new Error('device scopes are invalid')
  }
  return {
    deviceId: row.device_id,
    displayName: row.display_name,
    scopes,
    revoked: Boolean(row.revoked_at),
    lastSeenAt: row.last_seen_at,
  }
}
