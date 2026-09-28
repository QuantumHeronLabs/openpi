import { createHash, randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import {
  type MobileGitMutationOperation,
  type MobileGitMutationResult,
  mobileGitMutationResultSchema,
} from '../../src/lib/mobile/v2'

const MOBILE_GIT_MUTATION_TTL_MS = 30 * 24 * 60 * 60_000

export interface MobileGitMutationBinding {
  deviceId: string
  requestId: string
  operation: MobileGitMutationOperation
  projectId: string
  expectedStatusRevision: string
  changeIds: readonly string[]
}

export type MobileGitMutationState = 'pending' | 'completed' | 'uncertain'

export interface MobileGitMutationReceipt {
  mutationId: string
  bindingHash: string
  state: MobileGitMutationState
  response: MobileGitMutationResult | null
  /** True only for the process that atomically created this receipt. */
  isNew: boolean
}

export interface MobileGitMutationRegistry {
  begin(binding: MobileGitMutationBinding): MobileGitMutationReceipt
  get(deviceId: string, requestId: string): MobileGitMutationReceipt | null
  complete(mutationId: string, response: MobileGitMutationResult): void
  /** Remove only a receipt that cannot have crossed the index-write boundary. */
  abandonPending(mutationId: string): void
  markUncertain(mutationId: string): void
  clearDevice(deviceId: string): void
}

export function canonicalGitMutationBindingHash(binding: MobileGitMutationBinding): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        binding.deviceId,
        binding.requestId,
        binding.operation,
        binding.projectId,
        binding.expectedStatusRevision,
        [...binding.changeIds].sort(),
      ])
    )
    .digest('hex')
}

/** Durable request binding for a possible index mutation. Pending work is never replayed. */
export class MobileGitMutationStore implements MobileGitMutationRegistry {
  constructor(private readonly db: Database.Database) {}

  begin(binding: MobileGitMutationBinding): MobileGitMutationReceipt {
    this.expire()
    const existing = this.get(binding.deviceId, binding.requestId)
    if (existing) return existing
    const mutationId = randomUUID()
    const now = Date.now()
    this.db
      .prepare(
        `insert into mobile_git_mutations(
          mutation_id, device_id, request_id, operation, project_id, expected_status_revision,
          change_ids_json, binding_hash, state, created_at, updated_at, expires_at
        ) values (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`
      )
      .run(
        mutationId,
        binding.deviceId,
        binding.requestId,
        binding.operation,
        binding.projectId,
        binding.expectedStatusRevision,
        JSON.stringify([...binding.changeIds].sort()),
        canonicalGitMutationBindingHash(binding),
        now,
        now,
        now + MOBILE_GIT_MUTATION_TTL_MS
      )
    const created = this.get(binding.deviceId, binding.requestId)
    if (!created) throw new Error('mobile Git mutation receipt was not created')
    return { ...created, isNew: true }
  }

  get(deviceId: string, requestId: string): MobileGitMutationReceipt | null {
    this.expire()
    const row = this.db
      .prepare(
        `select mutation_id, binding_hash, state, response_json
         from mobile_git_mutations where device_id=? and request_id=?`
      )
      .get(deviceId, requestId) as MutationRow | undefined
    return row ? receiptFromRow(row) : null
  }

  complete(mutationId: string, response: MobileGitMutationResult): void {
    const parsed = mobileGitMutationResultSchema.parse(response)
    const now = Date.now()
    const result = this.db
      .prepare(
        `update mobile_git_mutations set state='completed', response_json=?, updated_at=?, expires_at=?
         where mutation_id=? and state='pending'`
      )
      .run(JSON.stringify(parsed), now, now + MOBILE_GIT_MUTATION_TTL_MS, mutationId)
    if (result.changes !== 1) throw new Error('mobile Git mutation result could not be recorded')
  }

  abandonPending(mutationId: string): void {
    this.db
      .prepare("delete from mobile_git_mutations where mutation_id=? and state='pending'")
      .run(mutationId)
  }

  markUncertain(mutationId: string): void {
    const now = Date.now()
    this.db
      .prepare(
        `update mobile_git_mutations set state='uncertain', updated_at=?, expires_at=?
         where mutation_id=? and state in ('pending', 'completed')`
      )
      .run(now, now + MOBILE_GIT_MUTATION_TTL_MS, mutationId)
  }

  clearDevice(deviceId: string): void {
    this.db.prepare('delete from mobile_git_mutations where device_id=?').run(deviceId)
  }

  private expire(now = Date.now()): void {
    this.db.prepare('delete from mobile_git_mutations where expires_at <= ?').run(now)
  }
}

/** Test-only fallback. Production injects MobileStore.gitMutations. */
export class MemoryGitMutationStore implements MobileGitMutationRegistry {
  private readonly receipts = new Map<string, MobileGitMutationReceipt>()

  begin(binding: MobileGitMutationBinding): MobileGitMutationReceipt {
    const key = receiptKey(binding.deviceId, binding.requestId)
    const existing = this.receipts.get(key)
    if (existing) return { ...existing, isNew: false }
    const receipt: MobileGitMutationReceipt = {
      mutationId: randomUUID(),
      bindingHash: canonicalGitMutationBindingHash(binding),
      state: 'pending',
      response: null,
      isNew: false,
    }
    this.receipts.set(key, receipt)
    return { ...receipt, isNew: true }
  }

  get(deviceId: string, requestId: string): MobileGitMutationReceipt | null {
    return this.receipts.get(receiptKey(deviceId, requestId)) ?? null
  }

  complete(mutationId: string, response: MobileGitMutationResult): void {
    const receipt = this.byMutationId(mutationId)
    if (!receipt || receipt.state !== 'pending')
      throw new Error('mobile Git mutation is not pending')
    receipt.state = 'completed'
    receipt.response = mobileGitMutationResultSchema.parse(response)
  }

  abandonPending(mutationId: string): void {
    for (const [key, receipt] of this.receipts) {
      if (receipt.mutationId === mutationId && receipt.state === 'pending') {
        this.receipts.delete(key)
        return
      }
    }
  }

  markUncertain(mutationId: string): void {
    const receipt = this.byMutationId(mutationId)
    if (receipt && receipt.state !== 'uncertain') receipt.state = 'uncertain'
  }

  clearDevice(deviceId: string): void {
    for (const key of this.receipts.keys())
      if (key.startsWith(`${deviceId}:`)) this.receipts.delete(key)
  }

  private byMutationId(mutationId: string): MobileGitMutationReceipt | null {
    for (const receipt of this.receipts.values())
      if (receipt.mutationId === mutationId) return receipt
    return null
  }
}

interface MutationRow {
  mutation_id: string
  binding_hash: string
  state: string
  response_json: string | null
}

function receiptFromRow(row: MutationRow): MobileGitMutationReceipt | null {
  const state = mutationState(row.state)
  if (!state) return null
  const response = parseResponse(row.response_json)
  if (state === 'completed' && !response) return null
  return {
    mutationId: row.mutation_id,
    bindingHash: row.binding_hash,
    state,
    response,
    isNew: false,
  }
}

function mutationState(value: string): MobileGitMutationState | null {
  switch (value) {
    case 'pending':
    case 'completed':
    case 'uncertain':
      return value
    default:
      return null
  }
}

function parseResponse(value: string | null): MobileGitMutationResult | null {
  if (!value) return null
  try {
    const parsed = mobileGitMutationResultSchema.safeParse(JSON.parse(value))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}

function receiptKey(deviceId: string, requestId: string): string {
  return `${deviceId}:${requestId}`
}
