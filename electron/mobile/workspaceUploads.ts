import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import {
  canonicalBase64ByteLength,
  MOBILE_WORKSPACE_MAX_UPLOAD_CHUNK_BYTES,
  MOBILE_WORKSPACE_MAX_UPLOAD_CHUNKS,
} from '../../src/lib/mobile/workspaceSave'
import {
  MOBILE_WORKSPACE_UPLOAD_TTL_MS,
  type MobileWorkspaceSaveBinding,
  type MobileWorkspaceSaveReceipt,
  type MobileWorkspaceSaveRegistry,
} from './saveTypes'
import { MobileWorkspaceUploadCleanup } from './workspaceUploadCleanup'
import { MobileWorkspaceUploadFiles } from './workspaceUploadFiles'
import type {
  MobileWorkspaceUpload,
  MobileWorkspaceUploadOptions,
  WorkspaceUploadGuard,
  WorkspaceUploadProgress,
} from './workspaceUploadTypes'
import { WorkspaceWriteError } from './workspaceWriteError'

/** Private main-owned chunk staging. It never deletes the whole root on startup. */
export class MobileWorkspaceUploads {
  private readonly files: MobileWorkspaceUploadFiles
  private readonly uploads = new Map<string, MobileWorkspaceUpload>()
  private readonly lifecycle: MobileWorkspaceUploadCleanup
  private readonly uploadTtlMs: number
  private readonly ready: Promise<void>

  constructor(
    root: string,
    private readonly saves: MobileWorkspaceSaveRegistry,
    options: MobileWorkspaceUploadOptions = {}
  ) {
    this.files = new MobileWorkspaceUploadFiles(root)
    this.lifecycle = new MobileWorkspaceUploadCleanup(this.files, saves, this.uploads)
    this.uploadTtlMs =
      Number.isSafeInteger(options.uploadTtlMs) && (options.uploadTtlMs ?? 0) > 0
        ? (options.uploadTtlMs ?? MOBILE_WORKSPACE_UPLOAD_TTL_MS)
        : MOBILE_WORKSPACE_UPLOAD_TTL_MS
    this.ready = this.files.initialize(saves)
  }

  async begin(
    binding: MobileWorkspaceSaveBinding,
    guard?: WorkspaceUploadGuard
  ): Promise<WorkspaceUploadProgress> {
    await this.ready
    return this.whileOpen(async () => {
      this.lifecycle.cleanup()
      await guard?.()
      this.assertOpen()
      const receipt = this.saves.begin(binding)
      if (receipt.state !== 'uploading' && receipt.state !== 'ready')
        throw new WorkspaceWriteError('request_in_progress')
      const existing = this.uploads.get(receipt.uploadId)
      if (existing) return this.progress(existing)
      if (receipt.uploadId !== binding.uploadId)
        throw new WorkspaceWriteError('resource_unavailable')
      let stagingCreated = false
      try {
        await this.files.create(receipt.uploadId)
        stagingCreated = true
        this.assertOpen()
      } catch (error) {
        if (stagingCreated) await this.lifecycle.discard(receipt.deviceId, receipt.uploadId)
        else this.saves.cancel(binding.deviceId, receipt.uploadId)
        if (error instanceof WorkspaceWriteError) throw error
        throw new WorkspaceWriteError('internal_unavailable')
      }
      try {
        await guard?.()
        this.assertOpen()
        const upload: MobileWorkspaceUpload = {
          receipt,
          nextSequence: 0,
          receivedBytes: 0,
          chunks: new Map(),
          expiresAt: Date.now() + this.uploadTtlMs,
        }
        this.assertOpen()
        this.uploads.set(receipt.uploadId, upload)
        this.lifecycle.schedule(upload)
        if (receipt.byteCount === 0) this.saves.markReady(binding.deviceId, receipt.uploadId)
        return this.progress(upload)
      } catch (error) {
        await this.lifecycle.discard(receipt.deviceId, receipt.uploadId)
        throw error
      }
    })
  }

  async chunk(
    deviceId: string,
    uploadId: string,
    sequence: number,
    encoded: string,
    guard?: WorkspaceUploadGuard
  ): Promise<WorkspaceUploadProgress> {
    await this.ready
    return this.whileOpen(async () => {
      this.lifecycle.cleanup()
      await guard?.()
      this.assertOpen()
      const upload = this.owned(deviceId, uploadId)
      const length = canonicalBase64ByteLength(encoded)
      if (
        length === null ||
        length === 0 ||
        length > MOBILE_WORKSPACE_MAX_UPLOAD_CHUNK_BYTES ||
        sequence >= MOBILE_WORKSPACE_MAX_UPLOAD_CHUNKS
      )
        throw new WorkspaceWriteError('invalid_request')
      const bytes = Buffer.from(encoded, 'base64')
      if (bytes.byteLength !== length) throw new WorkspaceWriteError('invalid_request')
      const existing = upload.chunks.get(sequence)
      if (existing !== undefined) {
        if (existing !== encoded) throw new WorkspaceWriteError('invalid_request')
        return this.progress(upload)
      }
      if (sequence !== upload.nextSequence) throw new WorkspaceWriteError('invalid_request')
      if (upload.receivedBytes + bytes.byteLength > upload.receipt.byteCount)
        throw new WorkspaceWriteError('payload_too_large')
      try {
        await fs.writeFile(this.files.chunkPath(uploadId, sequence), bytes, {
          flag: 'wx',
          mode: 0o600,
        })
        this.assertOpen()
      } catch (error) {
        if (error instanceof WorkspaceWriteError) {
          await this.lifecycle.discard(deviceId, uploadId)
          throw error
        }
        throw new WorkspaceWriteError('internal_unavailable')
      }
      try {
        await guard?.()
        this.assertOpen()
        upload.chunks.set(sequence, encoded)
        upload.nextSequence += 1
        upload.receivedBytes += bytes.byteLength
        upload.expiresAt = Date.now() + this.uploadTtlMs
        this.assertOpen()
        this.lifecycle.schedule(upload)
        if (upload.receivedBytes === upload.receipt.byteCount)
          this.saves.markReady(deviceId, uploadId)
        return this.progress(upload)
      } catch (error) {
        await this.lifecycle.discard(deviceId, uploadId)
        throw error
      }
    })
  }

  async bytes(
    deviceId: string,
    uploadId: string
  ): Promise<{ receipt: MobileWorkspaceSaveReceipt; bytes: Buffer }> {
    await this.ready
    return this.whileOpen(async () => {
      this.lifecycle.cleanup()
      const upload = this.owned(deviceId, uploadId)
      if (upload.receivedBytes !== upload.receipt.byteCount)
        throw new WorkspaceWriteError('invalid_request')
      const chunks: Buffer[] = []
      for (let sequence = 0; sequence < upload.nextSequence; sequence += 1) {
        const part = this.files.chunkPath(uploadId, sequence)
        try {
          const stats = await fs.lstat(part)
          if (stats.isSymbolicLink() || !stats.isFile())
            throw new WorkspaceWriteError('resource_forbidden')
          chunks.push(await fs.readFile(part))
        } catch (error) {
          if (error instanceof WorkspaceWriteError) throw error
          throw new WorkspaceWriteError('resource_unavailable')
        }
      }
      const bytes = Buffer.concat(chunks)
      if (bytes.byteLength !== upload.receipt.byteCount)
        throw new WorkspaceWriteError('invalid_request')
      if (createHash('sha256').update(bytes).digest('hex') !== upload.receipt.finalHash)
        throw new WorkspaceWriteError('invalid_request')
      this.assertOpen()
      return { receipt: upload.receipt, bytes }
    })
  }

  async getProgress(deviceId: string, uploadId: string): Promise<WorkspaceUploadProgress | null> {
    await this.ready
    // Progress is memory-only. Expiry is timer-driven so this read never starts
    // cleanup concurrently with a close barrier.
    if (this.lifecycle.lifetime.closed) return null
    const upload = this.uploads.get(uploadId)
    return upload && upload.receipt.deviceId === deviceId ? this.progress(upload) : null
  }

  async cancel(deviceId: string, uploadId: string): Promise<void> {
    await this.ready
    await this.whileOpen(async () => {
      const receipt = this.saves.cancel(deviceId, uploadId)
      if (!receipt) throw new WorkspaceWriteError('resource_unavailable')
      this.uploads.delete(uploadId)
      this.lifecycle.cancel(uploadId)
      await this.lifecycle.removeOrUncertain(receipt)
    })
  }

  async complete(deviceId: string, uploadId: string): Promise<void> {
    await this.ready
    await this.whileOpen(async () => {
      const receipt = this.saves.getUpload(deviceId, uploadId)
      const upload = this.uploads.get(uploadId)
      if (upload && upload.receipt.deviceId !== deviceId)
        throw new WorkspaceWriteError('resource_unavailable')
      this.uploads.delete(uploadId)
      this.lifecycle.cancel(uploadId)
      if (receipt) await this.lifecycle.removeOrUncertain(receipt)
      else await this.files.remove(uploadId)
    })
  }

  async detachForCommit(deviceId: string, uploadId: string): Promise<void> {
    await this.ready
    await this.whileOpen(async () => {
      this.owned(deviceId, uploadId)
      const receipt = this.saves.getUpload(deviceId, uploadId)
      this.uploads.delete(uploadId)
      this.lifecycle.cancel(uploadId)
      if (receipt) await this.lifecycle.removeOrUncertain(receipt)
      else await this.files.remove(uploadId)
    })
  }

  async abort(deviceId: string, uploadId: string): Promise<void> {
    await this.ready
    await this.whileOpen(async () => this.lifecycle.discard(deviceId, uploadId))
  }

  async clearDevice(deviceId: string): Promise<void> {
    await this.ready
    await this.whileOpen(async () => {
      let failed = false
      for (const uploadId of this.saves.clearDevice(deviceId)) {
        const receipt = this.saves.getUpload(deviceId, uploadId)
        this.uploads.delete(uploadId)
        this.lifecycle.cancel(uploadId)
        try {
          if (receipt) await this.lifecycle.removeOrUncertain(receipt)
          else await this.files.remove(uploadId)
        } catch {
          // Continue settling every UUID directory; each failed receipt is
          // already marked uncertain by removeOrUncertain.
          failed = true
        }
      }
      if (failed) throw new WorkspaceWriteError('internal_unavailable')
    })
  }

  async close(): Promise<void> {
    await this.lifecycle.close(this.ready)
  }

  private owned(deviceId: string, uploadId: string): MobileWorkspaceUpload {
    const upload = this.uploads.get(uploadId)
    if (!upload || upload.receipt.deviceId !== deviceId)
      throw new WorkspaceWriteError('resource_unavailable')
    return upload
  }

  private progress(upload: MobileWorkspaceUpload): WorkspaceUploadProgress {
    return {
      uploadId: upload.receipt.uploadId,
      receivedBytes: upload.receivedBytes,
      size: upload.receipt.byteCount,
      nextSequence: upload.nextSequence,
    }
  }

  private assertOpen(): void {
    if (this.lifecycle.lifetime.closed) throw new WorkspaceWriteError('internal_unavailable')
  }

  private async whileOpen<T>(action: () => Promise<T>): Promise<T> {
    const release = this.lifecycle.lifetime.acquire()
    if (!release) throw new WorkspaceWriteError('internal_unavailable')
    try {
      this.assertOpen()
      return await action()
    } finally {
      release()
    }
  }
}
