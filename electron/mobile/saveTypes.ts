import { createHash } from 'node:crypto'
import type { MobileWorkspaceFileSaveCommitResponse } from '../../src/lib/mobile/workspaceSave'

export const MOBILE_WORKSPACE_UPLOAD_TTL_MS = 15 * 60_000
export const MOBILE_WORKSPACE_RECEIPT_TTL_MS = 30 * 24 * 60 * 60_000
export const MOBILE_WORKSPACE_MAX_ACTIVE_UPLOADS = 4
export const MOBILE_WORKSPACE_MAX_RESERVED_UPLOAD_BYTES = 4 * 1024 * 1024

export type MobileWorkspaceSaveState =
  | 'uploading'
  | 'ready'
  | 'committing'
  | 'committed'
  | 'uncertain'
  | 'cancelled'
  | 'expired'

export interface MobileWorkspaceSaveBinding {
  deviceId: string
  projectId: string
  resourceId: string
  beginRequestId: string
  uploadId: string
  displayPath: string
  baseHash: string
  finalHash: string
  byteCount: number
}

export interface MobileWorkspaceSaveReceipt extends MobileWorkspaceSaveBinding {
  receiptId: string
  commitRequestId: string | null
  bindingHash: string
  state: MobileWorkspaceSaveState
  response: MobileWorkspaceFileSaveCommitResponse | null
  expiresAt: number
}

export interface MobileWorkspaceSaveRegistry {
  begin(binding: MobileWorkspaceSaveBinding): MobileWorkspaceSaveReceipt
  getBegin(deviceId: string, beginRequestId: string): MobileWorkspaceSaveReceipt | null
  getUpload(deviceId: string, uploadId: string): MobileWorkspaceSaveReceipt | null
  getUploadById(uploadId: string): MobileWorkspaceSaveReceipt | null
  getCommit(deviceId: string, commitRequestId: string): MobileWorkspaceSaveReceipt | null
  markReady(deviceId: string, uploadId: string): void
  bindCommit(
    deviceId: string,
    uploadId: string,
    commitRequestId: string
  ): MobileWorkspaceSaveReceipt
  markCommitted(receiptId: string, response: MobileWorkspaceFileSaveCommitResponse): void
  markUncertain(receiptId: string): void
  cancel(deviceId: string, uploadId: string): MobileWorkspaceSaveReceipt | null
  abort(deviceId: string, uploadId: string): MobileWorkspaceSaveReceipt | null
  expire(now?: number): MobileWorkspaceSaveReceipt[]
  abandonPending(): string[]
  clearDevice(deviceId: string): string[]
}

export function canonicalSaveBindingHash(binding: MobileWorkspaceSaveBinding): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        binding.deviceId,
        binding.projectId,
        binding.resourceId,
        binding.beginRequestId,
        binding.uploadId,
        binding.displayPath,
        binding.baseHash,
        binding.finalHash,
        binding.byteCount,
      ])
    )
    .digest('hex')
}

/** Excludes the server-issued upload ID so a crashed begin can be resumed exactly once. */
export function canonicalSaveBeginHash(binding: MobileWorkspaceSaveBinding): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        binding.deviceId,
        binding.projectId,
        binding.resourceId,
        binding.beginRequestId,
        binding.displayPath,
        binding.baseHash,
        binding.finalHash,
        binding.byteCount,
      ])
    )
    .digest('hex')
}

/** Binds the irreversible commit request to every immutable upload coordinate. */
export function canonicalSaveCommitBindingHash(
  binding: MobileWorkspaceSaveBinding,
  commitRequestId: string
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        binding.deviceId,
        binding.projectId,
        binding.resourceId,
        binding.beginRequestId,
        commitRequestId,
        binding.uploadId,
        binding.displayPath,
        binding.baseHash,
        binding.finalHash,
        binding.byteCount,
      ])
    )
    .digest('hex')
}
