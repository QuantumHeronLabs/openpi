import { createHash, randomUUID } from 'node:crypto'
import type {
  MobileWorkspaceResourceInput,
  MobileWorkspaceResourceRecord,
  MobileWorkspaceResourceRegistry,
} from '../electron/mobile/resourceStore'
import type {
  MobileWorkspaceSaveBinding,
  MobileWorkspaceSaveReceipt,
  MobileWorkspaceSaveRegistry,
} from '../electron/mobile/saveTypes'
import {
  canonicalSaveBeginHash,
  canonicalSaveCommitBindingHash,
  MOBILE_WORKSPACE_MAX_ACTIVE_UPLOADS,
  MOBILE_WORKSPACE_MAX_RESERVED_UPLOAD_BYTES,
} from '../electron/mobile/saveTypes'
import { WorkspaceWriteError } from '../electron/mobile/workspaceWriteError'
import type { MobileWorkspaceFileSaveCommitResponse } from '../src/lib/mobile/v2'

export function sha256(value: Buffer | string): string {
  return createHash('sha256').update(value).digest('hex')
}

export class MemoryResources implements MobileWorkspaceResourceRegistry {
  private readonly records = new Map<string, MobileWorkspaceResourceRecord>()
  private readonly byTarget = new Map<string, string>()
  private readonly safeReads = new Set<string>()

  remember(input: MobileWorkspaceResourceInput): MobileWorkspaceResourceRecord {
    const key = `${input.projectId}:${input.targetPath}`
    const resourceId = this.byTarget.get(key) ?? randomUUID()
    const record: MobileWorkspaceResourceRecord = {
      resourceId,
      projectId: input.projectId,
      origin: input.origin,
      targetPath: input.targetPath,
      displayPath: input.displayPath,
      kind: input.kind,
      size: input.size ?? null,
      revision: input.revision ?? null,
    }
    this.byTarget.set(key, resourceId)
    this.records.set(resourceId, record)
    return record
  }

  get(projectId: string, resourceId: string): MobileWorkspaceResourceRecord | null {
    const record = this.records.get(resourceId)
    return record?.projectId === projectId ? record : null
  }

  markSafeRead(deviceId: string, resource: MobileWorkspaceResourceRecord): void {
    if (resource.revision)
      this.safeReads.add(`${deviceId}:${resource.resourceId}:${resource.revision}`)
  }

  getOwned(
    deviceId: string,
    projectId: string,
    resourceId: string
  ): MobileWorkspaceResourceRecord | null {
    const record = this.get(projectId, resourceId)
    return record?.revision && this.safeReads.has(`${deviceId}:${resourceId}:${record.revision}`)
      ? record
      : null
  }

  clearDevice(deviceId: string): void {
    for (const key of this.safeReads) if (key.startsWith(`${deviceId}:`)) this.safeReads.delete(key)
  }
}

export class MemorySaves implements MobileWorkspaceSaveRegistry {
  private readonly receipts = new Map<string, MobileWorkspaceSaveReceipt>()

  begin(binding: MobileWorkspaceSaveBinding): MobileWorkspaceSaveReceipt {
    const existing = [...this.receipts.values()].find(
      (receipt) =>
        receipt.deviceId === binding.deviceId && receipt.beginRequestId === binding.beginRequestId
    )
    if (existing) {
      if (canonicalSaveBeginHash(existing) !== canonicalSaveBeginHash(binding))
        throw new WorkspaceWriteError('invalid_request')
      if (existing.state === 'committing') throw new WorkspaceWriteError('request_in_progress')
      if (existing.state === 'uncertain')
        throw new WorkspaceWriteError('request_outcome_unknown', true)
      if (existing.state !== 'uploading' && existing.state !== 'ready')
        throw new WorkspaceWriteError('resource_unavailable')
      return existing
    }
    const active = [...this.receipts.values()].filter(
      (receipt) =>
        receipt.deviceId === binding.deviceId &&
        (receipt.state === 'uploading' ||
          receipt.state === 'ready' ||
          receipt.state === 'committing')
    )
    if (
      active.length >= MOBILE_WORKSPACE_MAX_ACTIVE_UPLOADS ||
      active.reduce((total, receipt) => total + receipt.byteCount, 0) + binding.byteCount >
        MOBILE_WORKSPACE_MAX_RESERVED_UPLOAD_BYTES
    )
      throw new WorkspaceWriteError('payload_too_large')
    const receipt: MobileWorkspaceSaveReceipt = {
      ...binding,
      receiptId: randomUUID(),
      commitRequestId: null,
      bindingHash: sha256(JSON.stringify(binding)),
      state: 'uploading',
      response: null,
      expiresAt: Date.now() + 60_000,
    }
    this.receipts.set(receipt.uploadId, receipt)
    return receipt
  }

  getUpload(deviceId: string, uploadId: string): MobileWorkspaceSaveReceipt | null {
    const receipt = this.receipts.get(uploadId)
    return receipt?.deviceId === deviceId ? receipt : null
  }

  getUploadById(uploadId: string): MobileWorkspaceSaveReceipt | null {
    return this.receipts.get(uploadId) ?? null
  }

  getBegin(deviceId: string, beginRequestId: string): MobileWorkspaceSaveReceipt | null {
    return (
      [...this.receipts.values()].find(
        (receipt) => receipt.deviceId === deviceId && receipt.beginRequestId === beginRequestId
      ) ?? null
    )
  }

  getCommit(deviceId: string, requestId: string): MobileWorkspaceSaveReceipt | null {
    return (
      [...this.receipts.values()].find(
        (receipt) => receipt.deviceId === deviceId && receipt.commitRequestId === requestId
      ) ?? null
    )
  }

  markReady(deviceId: string, uploadId: string): void {
    this.require(deviceId, uploadId).state = 'ready'
  }

  bindCommit(deviceId: string, uploadId: string, requestId: string): MobileWorkspaceSaveReceipt {
    const prior = this.getCommit(deviceId, requestId)
    if (prior) {
      if (prior.uploadId !== uploadId) throw new WorkspaceWriteError('invalid_request')
      return prior
    }
    const receipt = this.require(deviceId, uploadId)
    if (receipt.state === 'committing') throw new WorkspaceWriteError('request_in_progress')
    if (receipt.state !== 'ready' && receipt.byteCount !== 0)
      throw new WorkspaceWriteError('invalid_request')
    receipt.commitRequestId = requestId
    receipt.bindingHash = canonicalSaveCommitBindingHash(receipt, requestId)
    receipt.state = 'committing'
    return receipt
  }

  markCommitted(receiptId: string, response: MobileWorkspaceFileSaveCommitResponse): void {
    const receipt = this.byReceipt(receiptId)
    receipt.state = 'committed'
    receipt.response = response
  }

  markUncertain(receiptId: string): void {
    this.byReceipt(receiptId).state = 'uncertain'
  }

  cancel(deviceId: string, uploadId: string): MobileWorkspaceSaveReceipt | null {
    const receipt = this.getUpload(deviceId, uploadId)
    if (!receipt || receipt.state === 'committed') return null
    if (receipt.state === 'committing') throw new WorkspaceWriteError('request_in_progress')
    receipt.state = 'cancelled'
    return receipt
  }

  abort(deviceId: string, uploadId: string): MobileWorkspaceSaveReceipt | null {
    const receipt = this.getUpload(deviceId, uploadId)
    if (!receipt || receipt.state === 'committed' || receipt.state === 'uncertain') return null
    receipt.state = 'cancelled'
    return receipt
  }

  expire(now = Date.now()): MobileWorkspaceSaveReceipt[] {
    const expired = [...this.receipts.values()].filter(
      (receipt) =>
        receipt.expiresAt <= now && (receipt.state === 'uploading' || receipt.state === 'ready')
    )
    for (const receipt of expired) receipt.state = 'expired'
    return expired
  }

  abandonPending(): string[] {
    const pending = [...this.receipts.values()].filter(
      (receipt) =>
        receipt.state === 'uploading' || receipt.state === 'ready' || receipt.state === 'committing'
    )
    for (const receipt of pending)
      receipt.state = receipt.state === 'committing' ? 'uncertain' : 'expired'
    return pending.map((receipt) => receipt.uploadId)
  }

  clearDevice(deviceId: string): string[] {
    const values = [...this.receipts.values()].filter((receipt) => receipt.deviceId === deviceId)
    for (const receipt of values) receipt.state = 'cancelled'
    return values.map((receipt) => receipt.uploadId)
  }

  receiptsForTest(): MobileWorkspaceSaveReceipt[] {
    return [...this.receipts.values()]
  }

  private require(deviceId: string, uploadId: string): MobileWorkspaceSaveReceipt {
    const receipt = this.getUpload(deviceId, uploadId)
    if (!receipt) throw new WorkspaceWriteError('resource_unavailable')
    return receipt
  }

  private byReceipt(receiptId: string): MobileWorkspaceSaveReceipt {
    const receipt = [...this.receipts.values()].find(
      (candidate) => candidate.receiptId === receiptId
    )
    if (!receipt) throw new Error('missing save receipt')
    return receipt
  }
}
