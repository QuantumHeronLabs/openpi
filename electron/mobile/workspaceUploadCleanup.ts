import type { MobileWorkspaceSaveReceipt, MobileWorkspaceSaveRegistry } from './saveTypes'
import type { MobileWorkspaceUploadFiles } from './workspaceUploadFiles'
import { MobileWorkspaceUploadLifetime } from './workspaceUploadLifetime'
import { settleWorkspaceUploadCleanup } from './workspaceUploadSettlement'
import type { MobileWorkspaceUpload } from './workspaceUploadTypes'
import { WorkspaceWriteError } from './workspaceWriteError'

/** Owns source-byte expiry, cleanup, and the close barrier for one staging registry. */
export class MobileWorkspaceUploadCleanup {
  readonly lifetime = new MobileWorkspaceUploadLifetime()

  constructor(
    private readonly files: MobileWorkspaceUploadFiles,
    private readonly saves: MobileWorkspaceSaveRegistry,
    private readonly uploads: Map<string, MobileWorkspaceUpload>
  ) {}

  cancel(uploadId: string): void {
    this.lifetime.cancel(uploadId)
  }

  schedule(upload: MobileWorkspaceUpload): void {
    const expectedExpiry = upload.expiresAt
    this.lifetime.schedule(upload.receipt.uploadId, expectedExpiry, () =>
      this.expire(upload.receipt.uploadId, expectedExpiry)
    )
  }

  cleanup(now = Date.now()): void {
    for (const receipt of this.saves.expire(now)) {
      this.uploads.delete(receipt.uploadId)
      this.cancel(receipt.uploadId)
      this.lifetime.track(this.cleanupSource(receipt))
    }
    for (const [uploadId, upload] of this.uploads) {
      if (upload.expiresAt > now) continue
      this.uploads.delete(uploadId)
      this.cancel(uploadId)
      this.lifetime.track(this.cleanupSource(upload.receipt))
    }
  }

  async close(ready: Promise<void>): Promise<void> {
    await this.lifetime.close(async () => {
      await ready.catch(() => undefined)
      const active = [...this.uploads.values()]
      this.uploads.clear()
      await Promise.all(active.map((upload) => this.cleanupSource(upload.receipt)))
    })
  }

  async discard(deviceId: string, uploadId: string): Promise<void> {
    const receipt = this.saves.getUpload(deviceId, uploadId)
    this.uploads.delete(uploadId)
    this.cancel(uploadId)
    if (receipt) await this.cleanupSource(receipt)
    else await this.files.remove(uploadId)
  }

  async removeOrUncertain(receipt: MobileWorkspaceSaveReceipt): Promise<void> {
    try {
      await this.files.remove(receipt.uploadId)
    } catch {
      this.saves.markUncertain(receipt.receiptId)
      throw new WorkspaceWriteError('internal_unavailable')
    }
  }

  private async expire(uploadId: string, expectedExpiry: number): Promise<void> {
    const release = this.lifetime.acquire()
    if (!release) return
    try {
      const upload = this.uploads.get(uploadId)
      if (!upload || upload.expiresAt !== expectedExpiry) return
      this.uploads.delete(uploadId)
      await this.cleanupSource(upload.receipt)
    } finally {
      release()
    }
  }

  private async cleanupSource(receipt: MobileWorkspaceSaveReceipt): Promise<void> {
    await settleWorkspaceUploadCleanup(this.saves, receipt, () =>
      this.files.remove(receipt.uploadId)
    )
  }
}
