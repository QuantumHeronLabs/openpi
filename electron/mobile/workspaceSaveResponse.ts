import { mobileWorkspaceFileSaveCommitResponseSchema } from '../../src/lib/mobile/workspaceSave'
import type { MobileWorkspaceSaveReceipt } from './saveTypes'

/** Builds the only durable save receipt shape allowed across the mobile boundary. */
export function projectWorkspaceSaveReceipt(
  receipt: MobileWorkspaceSaveReceipt,
  revision: string,
  size: number
) {
  return mobileWorkspaceFileSaveCommitResponseSchema.parse({
    receiptId: receipt.receiptId,
    resourceId: receipt.resourceId,
    displayPath: receipt.displayPath,
    size,
    revision,
    finalHash: receipt.finalHash,
  })
}
