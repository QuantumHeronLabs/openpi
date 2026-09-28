import type { MobileWorkspaceSaveReceipt } from './saveTypes'

export interface MobileWorkspaceUploadOptions {
  uploadTtlMs?: number
}

export interface WorkspaceUploadProgress {
  uploadId: string
  receivedBytes: number
  size: number
  nextSequence: number
}

export type WorkspaceUploadGuard = () => void | Promise<void>

export interface MobileWorkspaceUpload {
  receipt: MobileWorkspaceSaveReceipt
  nextSequence: number
  receivedBytes: number
  chunks: Map<number, string>
  expiresAt: number
}
