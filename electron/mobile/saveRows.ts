import type { MobileWorkspaceFileSaveCommitResponse } from '../../src/lib/mobile/workspaceSave'
import { mobileWorkspaceFileSaveCommitResponseSchema } from '../../src/lib/mobile/workspaceSave'
import type { MobileWorkspaceSaveReceipt, MobileWorkspaceSaveState } from './saveTypes'

export interface SaveRow {
  receipt_id: string
  device_id: string
  project_id: string
  resource_id: string
  begin_request_id: string
  commit_request_id: string | null
  upload_id: string
  display_path: string
  base_hash: string
  final_hash: string
  byte_count: number
  binding_hash: string
  state: MobileWorkspaceSaveState
  response_json: string | null
  expires_at: number
}

export function parseSaveResponse(
  value: string | null
): MobileWorkspaceFileSaveCommitResponse | null {
  if (!value) return null
  try {
    const parsed = mobileWorkspaceFileSaveCommitResponseSchema.safeParse(JSON.parse(value))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

export function saveReceiptFromRow(row: SaveRow): MobileWorkspaceSaveReceipt {
  return {
    receiptId: row.receipt_id,
    deviceId: row.device_id,
    projectId: row.project_id,
    resourceId: row.resource_id,
    beginRequestId: row.begin_request_id,
    commitRequestId: row.commit_request_id,
    uploadId: row.upload_id,
    displayPath: row.display_path,
    baseHash: row.base_hash,
    finalHash: row.final_hash,
    byteCount: row.byte_count,
    bindingHash: row.binding_hash,
    state: row.state,
    response: parseSaveResponse(row.response_json),
    expiresAt: row.expires_at,
  }
}
