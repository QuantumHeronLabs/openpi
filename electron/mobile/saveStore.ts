import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import type { MobileWorkspaceFileSaveCommitResponse } from '../../src/lib/mobile/workspaceSave'
import { requireMobileWorkspaceUploadQuota } from './saveQuota'
import { type SaveRow, saveReceiptFromRow } from './saveRows'
import {
  canonicalSaveBeginHash,
  canonicalSaveBindingHash,
  canonicalSaveCommitBindingHash,
  MOBILE_WORKSPACE_RECEIPT_TTL_MS,
  MOBILE_WORKSPACE_UPLOAD_TTL_MS,
  type MobileWorkspaceSaveBinding,
  type MobileWorkspaceSaveReceipt,
  type MobileWorkspaceSaveRegistry,
  type MobileWorkspaceSaveState,
} from './saveTypes'
import { WorkspaceWriteError } from './workspaceWriteError'

/** Durable save-operation binding and receipts; uploaded source bytes never enter this store. */
export class MobileSaveStore implements MobileWorkspaceSaveRegistry {
  constructor(private readonly db: Database.Database) {}

  begin(binding: MobileWorkspaceSaveBinding): MobileWorkspaceSaveReceipt {
    this.expire()
    const existing = this.rowByBegin(binding.deviceId, binding.beginRequestId)
    if (existing) {
      const prior = saveReceiptFromRow(existing)
      if (canonicalSaveBeginHash(prior) !== canonicalSaveBeginHash(binding))
        throw new WorkspaceWriteError('invalid_request')
      if (prior.state === 'committing') throw new WorkspaceWriteError('request_in_progress')
      if (prior.state === 'uncertain')
        throw new WorkspaceWriteError('request_outcome_unknown', true)
      if (prior.state !== 'uploading' && prior.state !== 'ready')
        throw new WorkspaceWriteError('resource_unavailable')
      return prior
    }
    requireMobileWorkspaceUploadQuota(this.db, binding.deviceId, binding.byteCount)
    const receiptId = randomUUID()
    const expiresAt = Date.now() + MOBILE_WORKSPACE_UPLOAD_TTL_MS
    const hash = canonicalSaveBindingHash(binding)
    this.db
      .prepare(
        `insert into mobile_workspace_saves(
          receipt_id, device_id, project_id, resource_id, begin_request_id, upload_id,
          display_path, base_hash, final_hash, byte_count, binding_hash, state, created_at, updated_at, expires_at
        ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'uploading', ?, ?, ?)`
      )
      .run(
        receiptId,
        binding.deviceId,
        binding.projectId,
        binding.resourceId,
        binding.beginRequestId,
        binding.uploadId,
        binding.displayPath,
        binding.baseHash,
        binding.finalHash,
        binding.byteCount,
        hash,
        Date.now(),
        Date.now(),
        expiresAt
      )
    const created = this.getUpload(binding.deviceId, binding.uploadId)
    if (!created) throw new WorkspaceWriteError('internal_unavailable')
    return created
  }

  getUpload(deviceId: string, uploadId: string): MobileWorkspaceSaveReceipt | null {
    return this.find('device_id = ? and upload_id = ?', deviceId, uploadId)
  }

  getUploadById(uploadId: string): MobileWorkspaceSaveReceipt | null {
    return this.find('upload_id = ?', uploadId)
  }

  getBegin(deviceId: string, beginRequestId: string): MobileWorkspaceSaveReceipt | null {
    return this.find('device_id = ? and begin_request_id = ?', deviceId, beginRequestId)
  }

  getCommit(deviceId: string, commitRequestId: string): MobileWorkspaceSaveReceipt | null {
    return this.find('device_id = ? and commit_request_id = ?', deviceId, commitRequestId)
  }

  markReady(deviceId: string, uploadId: string): void {
    this.change(deviceId, uploadId, "state in ('uploading', 'ready')", 'ready')
  }

  bindCommit(
    deviceId: string,
    uploadId: string,
    commitRequestId: string
  ): MobileWorkspaceSaveReceipt {
    const prior = this.getCommit(deviceId, commitRequestId)
    if (prior) {
      if (prior.uploadId !== uploadId) throw new WorkspaceWriteError('invalid_request')
      return prior
    }
    const current = this.getUpload(deviceId, uploadId)
    if (!current || current.state === 'cancelled' || current.state === 'expired')
      throw new WorkspaceWriteError('resource_unavailable')
    if (current.state === 'committing') throw new WorkspaceWriteError('request_in_progress')
    if (current.state === 'uncertain')
      throw new WorkspaceWriteError('request_outcome_unknown', true)
    if (current.state !== 'ready' && current.byteCount !== 0)
      throw new WorkspaceWriteError('invalid_request')
    const result = this.db
      .prepare(
        `update mobile_workspace_saves set commit_request_id=?, binding_hash=?, state='committing',
         updated_at=?, expires_at=? where receipt_id=? and state in ('ready', 'uploading')`
      )
      .run(
        commitRequestId,
        canonicalSaveCommitBindingHash(current, commitRequestId),
        Date.now(),
        Date.now() + MOBILE_WORKSPACE_UPLOAD_TTL_MS,
        current.receiptId
      )
    if (result.changes !== 1) throw new WorkspaceWriteError('request_in_progress')
    const bound = this.getCommit(deviceId, commitRequestId)
    if (!bound) throw new WorkspaceWriteError('internal_unavailable')
    return bound
  }

  markCommitted(receiptId: string, response: MobileWorkspaceFileSaveCommitResponse): void {
    const result = this.db
      .prepare(
        `update mobile_workspace_saves set state='committed', response_json=?, updated_at=?, expires_at=?
         where receipt_id=? and state in ('committing', 'uncertain')`
      )
      .run(
        JSON.stringify(response),
        Date.now(),
        Date.now() + MOBILE_WORKSPACE_RECEIPT_TTL_MS,
        receiptId
      )
    if (result.changes !== 1) throw new WorkspaceWriteError('request_outcome_unknown', true)
  }

  markUncertain(receiptId: string): void {
    this.db
      .prepare(
        `update mobile_workspace_saves set state='uncertain', updated_at=?, expires_at=?
         where receipt_id=? and state in ('uploading', 'ready', 'committing', 'committed', 'cancelled', 'expired')`
      )
      .run(Date.now(), Date.now() + MOBILE_WORKSPACE_RECEIPT_TTL_MS, receiptId)
  }

  cancel(deviceId: string, uploadId: string): MobileWorkspaceSaveReceipt | null {
    const current = this.getUpload(deviceId, uploadId)
    if (
      !current ||
      current.state === 'committed' ||
      current.state === 'cancelled' ||
      current.state === 'expired'
    )
      return null
    if (current.state === 'committing') throw new WorkspaceWriteError('request_in_progress')
    if (current.state === 'uncertain')
      throw new WorkspaceWriteError('request_outcome_unknown', true)
    this.db
      .prepare(
        `update mobile_workspace_saves set state='cancelled', updated_at=?, expires_at=?
         where receipt_id=? and state in ('uploading', 'ready')`
      )
      .run(Date.now(), Date.now() + MOBILE_WORKSPACE_RECEIPT_TTL_MS, current.receiptId)
    return this.getUpload(deviceId, uploadId)
  }

  abort(deviceId: string, uploadId: string): MobileWorkspaceSaveReceipt | null {
    const current = this.getUpload(deviceId, uploadId)
    if (!current || current.state === 'committed' || current.state === 'uncertain') return null
    this.db
      .prepare(
        `update mobile_workspace_saves set state='cancelled', updated_at=?, expires_at=?
         where receipt_id=? and state in ('uploading', 'ready', 'committing')`
      )
      .run(Date.now(), Date.now() + MOBILE_WORKSPACE_RECEIPT_TTL_MS, current.receiptId)
    return this.getUpload(deviceId, uploadId)
  }

  expire(now = Date.now()): MobileWorkspaceSaveReceipt[] {
    const rows = this.db
      .prepare(
        `select receipt_id, device_id, project_id, resource_id, begin_request_id, commit_request_id,
         upload_id, display_path, base_hash, final_hash, byte_count, binding_hash, state, response_json, expires_at
         from mobile_workspace_saves
         where expires_at <= ? and state in ('uploading', 'ready')`
      )
      .all(now) as SaveRow[]
    this.db
      .prepare(
        `update mobile_workspace_saves set state='expired', updated_at=?, expires_at=?
         where expires_at <= ? and state in ('uploading', 'ready')`
      )
      .run(now, now + MOBILE_WORKSPACE_RECEIPT_TTL_MS, now)
    this.pruneTerminal(now)
    return rows.map(saveReceiptFromRow)
  }

  abandonPending(): string[] {
    const now = Date.now()
    const rows = this.db
      .prepare(
        `select upload_id from mobile_workspace_saves
         where state in ('uploading', 'ready', 'committing')`
      )
      .all() as Array<{ upload_id: string }>
    this.db
      .prepare(
        `update mobile_workspace_saves set state='expired', updated_at=?, expires_at=?
         where state in ('uploading', 'ready')`
      )
      .run(now, now)
    this.db
      .prepare(
        `update mobile_workspace_saves set state='uncertain', updated_at=?, expires_at=?
         where state='committing'`
      )
      .run(now, now + MOBILE_WORKSPACE_RECEIPT_TTL_MS)
    this.pruneTerminal(now)
    return rows.map((row) => row.upload_id)
  }

  clearDevice(deviceId: string): string[] {
    const rows = this.db
      .prepare(
        `select upload_id from mobile_workspace_saves
         where device_id=? and state <> 'committed'`
      )
      .all(deviceId) as Array<{ upload_id: string }>
    this.db
      .prepare(
        `update mobile_workspace_saves set state='cancelled', updated_at=?, expires_at=?
         where device_id=? and state in ('uploading', 'ready')`
      )
      .run(Date.now(), Date.now() + MOBILE_WORKSPACE_RECEIPT_TTL_MS, deviceId)
    this.db
      .prepare(
        `update mobile_workspace_saves set state='uncertain', updated_at=?, expires_at=?
         where device_id=? and state='committing'`
      )
      .run(Date.now(), Date.now() + MOBILE_WORKSPACE_RECEIPT_TTL_MS, deviceId)
    return rows.map((row) => row.upload_id)
  }

  private pruneTerminal(now: number): void {
    this.db
      .prepare(
        `delete from mobile_workspace_saves where expires_at <= ?
         and state in ('committed', 'uncertain', 'cancelled', 'expired')`
      )
      .run(now)
  }

  private change(
    deviceId: string,
    uploadId: string,
    allowed: string,
    state: MobileWorkspaceSaveState
  ): void {
    const result = this.db
      .prepare(
        `update mobile_workspace_saves set state=?, updated_at=?, expires_at=?
         where device_id=? and upload_id=? and ${allowed}`
      )
      .run(state, Date.now(), Date.now() + MOBILE_WORKSPACE_UPLOAD_TTL_MS, deviceId, uploadId)
    if (result.changes !== 1) throw new WorkspaceWriteError('resource_unavailable')
  }

  private rowByBegin(deviceId: string, beginRequestId: string): SaveRow | null {
    return this.findRow('device_id = ? and begin_request_id = ?', deviceId, beginRequestId)
  }

  private find(where: string, ...args: string[]): MobileWorkspaceSaveReceipt | null {
    const row = this.findRow(where, ...args)
    return row ? saveReceiptFromRow(row) : null
  }

  private findRow(where: string, ...args: string[]): SaveRow | null {
    const row = this.db
      .prepare(
        `select receipt_id, device_id, project_id, resource_id, begin_request_id, commit_request_id,
         upload_id, display_path, base_hash, final_hash, byte_count, binding_hash, state, response_json, expires_at
         from mobile_workspace_saves where ${where}`
      )
      .get(...args) as SaveRow | undefined
    return row ?? null
  }
}
