import { randomUUID } from 'node:crypto'
import {
  canonicalGitCommitBindingHash,
  type MobileGitCommitApproval,
  type MobileGitCommitBinding,
  MobileGitCommitBindingCollisionError,
  type MobileGitCommitRegistry,
  type MobileGitCommitResult,
  type MobileGitCommitReceipt as StoredReceipt,
} from '../electron/mobile/gitCommitStore'

/** Small durable-registry substitute for the real-repository commit tests. */
export class MemoryGitCommitRegistry implements MobileGitCommitRegistry {
  private readonly byRequest = new Map<string, StoredReceipt>()
  private readonly byId = new Map<string, StoredReceipt>()

  begin(binding: MobileGitCommitBinding, approval: MobileGitCommitApproval): StoredReceipt {
    const key = requestKey(binding.deviceId, binding.requestId)
    const bindingHash = canonicalGitCommitBindingHash(binding)
    const existing = this.byRequest.get(key)
    if (existing) {
      if (existing.bindingHash !== bindingHash) throw new MobileGitCommitBindingCollisionError()
      return copyReceipt(existing)
    }
    const receipt: StoredReceipt = {
      commitId: randomUUID(),
      projectId: binding.projectId,
      bindingHash,
      state: 'awaiting_approval',
      approvalId: approval.approvalId,
      expiresAt: approval.expiresAt,
      result: null,
      isNew: true,
    }
    this.byRequest.set(key, receipt)
    this.byId.set(receipt.commitId, receipt)
    return { ...copyReceipt(receipt), isNew: true }
  }

  get(deviceId: string, requestId: string): StoredReceipt | null {
    return this.copy(this.byRequest.get(requestKey(deviceId, requestId)))
  }

  getById(deviceId: string, commitId: string): StoredReceipt | null {
    const receipt = this.byId.get(commitId)
    return receipt && this.byRequest.get(requestKey(deviceId, this.requestId(receipt))) === receipt
      ? copyReceipt(receipt)
      : null
  }

  markExecuting(commitId: string): void {
    this.require(commitId, 'awaiting_approval').state = 'executing'
  }

  complete(commitId: string, result: MobileGitCommitResult): void {
    const receipt = this.require(commitId, 'executing')
    receipt.state = 'completed'
    receipt.result = { ...result }
  }

  deny(commitId: string): void {
    this.require(commitId, 'awaiting_approval').state = 'denied'
  }

  markUnknown(commitId: string): void {
    const receipt = this.byId.get(commitId)
    if (receipt && receipt.state !== 'denied') receipt.state = 'unknown'
  }

  clearDevice(deviceId: string): void {
    for (const [key, receipt] of this.byRequest) {
      if (!key.startsWith(`${deviceId}:`)) continue
      this.byRequest.delete(key)
      this.byId.delete(receipt.commitId)
    }
  }

  expire(): void {}

  private require(commitId: string, state: StoredReceipt['state']): StoredReceipt {
    const receipt = this.byId.get(commitId)
    if (!receipt || receipt.state !== state)
      throw new Error(`Unexpected receipt state for ${commitId}`)
    return receipt
  }

  private requestId(receipt: StoredReceipt): string {
    for (const [key, candidate] of this.byRequest) {
      if (candidate === receipt) return key.slice(key.indexOf(':') + 1)
    }
    throw new Error('Receipt request binding is missing')
  }

  private copy(receipt: StoredReceipt | undefined): StoredReceipt | null {
    return receipt ? copyReceipt(receipt) : null
  }
}

function requestKey(deviceId: string, requestId: string): string {
  return `${deviceId}:${requestId}`
}

function copyReceipt(receipt: StoredReceipt): StoredReceipt {
  return { ...receipt, result: receipt.result ? { ...receipt.result } : null, isNew: false }
}
