import type { MobileWorkspaceSaveReceipt, MobileWorkspaceSaveRegistry } from './saveTypes'

/** Settles source bytes only after their UUID staging directory is gone. */
export async function settleWorkspaceUploadCleanup(
  saves: MobileWorkspaceSaveRegistry,
  receipt: MobileWorkspaceSaveReceipt,
  remove: () => Promise<void>
): Promise<void> {
  try {
    await remove()
    saves.cancel(receipt.deviceId, receipt.uploadId)
  } catch {
    try {
      saves.markUncertain(receipt.receiptId)
    } catch {
      // The staging directory is still removed when persistence is already closed.
    }
  }
}
