import type Database from 'better-sqlite3'
import {
  MOBILE_WORKSPACE_MAX_ACTIVE_UPLOADS,
  MOBILE_WORKSPACE_MAX_RESERVED_UPLOAD_BYTES,
} from './saveTypes'
import { WorkspaceWriteError } from './workspaceWriteError'

/** Enforces durable, per-device source-byte reservations across gateway sockets. */
export function requireMobileWorkspaceUploadQuota(
  db: Database.Database,
  deviceId: string,
  byteCount: number
): void {
  const usage = db
    .prepare(
      `select count(*) as count, coalesce(sum(byte_count), 0) as bytes
       from mobile_workspace_saves
       where device_id=? and state in ('uploading', 'ready', 'committing') and expires_at > ?`
    )
    .get(deviceId, Date.now()) as { count: number; bytes: number }
  if (
    usage.count >= MOBILE_WORKSPACE_MAX_ACTIVE_UPLOADS ||
    usage.bytes + byteCount > MOBILE_WORKSPACE_MAX_RESERVED_UPLOAD_BYTES
  )
    throw new WorkspaceWriteError('payload_too_large')
}
