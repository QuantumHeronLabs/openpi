import { createHash, randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'

const MOBILE_GIT_COMMIT_RETENTION_MS = 30 * 24 * 60 * 60_000
export interface MobileGitCommitBinding {
  deviceId: string
  requestId: string
  projectId: string
  expectedStatusRevision: string
  stagedSetDigest: string
  changeIds: readonly string[]
  messageHash: string
}
export interface MobileGitCommitApproval {
  approvalId: string
  expiresAt: string
}
export interface MobileGitCommitResult {
  receiptId: string
  projectId: string
  statusRevision: string
  committedAt: string
}
export type MobileGitCommitState =
  | 'awaiting_approval'
  | 'executing'
  | 'completed'
  | 'denied'
  | 'unknown'
export interface MobileGitCommitReceipt {
  commitId: string
  projectId: string
  bindingHash: string
  state: MobileGitCommitState
  approvalId: string | null
  expiresAt: string | null
  result: MobileGitCommitResult | null
  /** True only for the process that atomically created this receipt. */
  isNew: boolean
}
export interface MobileGitCommitRegistry {
  begin(
    binding: MobileGitCommitBinding,
    approval: MobileGitCommitApproval,
    now?: number
  ): MobileGitCommitReceipt
  get(deviceId: string, requestId: string): MobileGitCommitReceipt | null
  getById(deviceId: string, commitId: string): MobileGitCommitReceipt | null
  markExecuting(commitId: string, now?: number): void
  complete(commitId: string, result: MobileGitCommitResult, now?: number): void
  deny(commitId: string, now?: number): void
  markUnknown(commitId: string, now?: number): void
  clearDevice(deviceId: string): void
  expire(now?: number): void
}
export class MobileGitCommitBindingCollisionError extends Error {
  constructor() {
    super('mobile Git commit request ID is already bound to a different request')
    this.name = 'MobileGitCommitBindingCollisionError'
  }
}

export function canonicalGitCommitBindingHash(binding: MobileGitCommitBinding): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        binding.deviceId,
        binding.requestId,
        binding.projectId,
        binding.expectedStatusRevision,
        binding.stagedSetDigest,
        [...binding.changeIds].sort(),
        binding.messageHash,
      ])
    )
    .digest('hex')
}

/** Durable record for a possible Git commit. It is never automatically replayed. */
export class MobileGitCommitStore implements MobileGitCommitRegistry {
  constructor(private readonly db: Database.Database) {}
  begin(
    binding: MobileGitCommitBinding,
    approval: MobileGitCommitApproval,
    now = Date.now()
  ): MobileGitCommitReceipt {
    assertBinding(binding)
    assertApproval(approval)
    this.expire(now)
    const bindingHash = canonicalGitCommitBindingHash(binding)
    const existing = this.find(binding.deviceId, binding.requestId)
    if (existing) {
      if (existing.bindingHash !== bindingHash) throw new MobileGitCommitBindingCollisionError()
      return existing
    }
    const commitId = randomUUID()
    this.db
      .prepare(
        `insert into mobile_git_commits(
          commit_id, device_id, request_id, project_id, expected_status_revision,
          staged_set_digest, change_ids_json, message_hash, binding_hash, state,
          approval_id, approval_expires_at, created_at, updated_at, expires_at
        ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, 'awaiting_approval', ?, ?, ?, ?, ?)`
      )
      .run(
        commitId,
        binding.deviceId,
        binding.requestId,
        binding.projectId,
        binding.expectedStatusRevision,
        binding.stagedSetDigest,
        JSON.stringify([...binding.changeIds].sort()),
        binding.messageHash,
        bindingHash,
        approval.approvalId,
        approval.expiresAt,
        now,
        now,
        now + MOBILE_GIT_COMMIT_RETENTION_MS
      )
    const created = this.find(binding.deviceId, binding.requestId)
    if (!created) throw new Error('mobile Git commit receipt was not created')
    return { ...created, isNew: true }
  }
  get(deviceId: string, requestId: string): MobileGitCommitReceipt | null {
    return this.find(deviceId, requestId, 'request_id')
  }
  getById(deviceId: string, commitId: string): MobileGitCommitReceipt | null {
    return this.find(deviceId, commitId, 'commit_id')
  }
  markExecuting(commitId: string, now = Date.now()): void {
    this.transition(commitId, 'executing', 'awaiting_approval', now)
  }
  complete(commitId: string, result: MobileGitCommitResult, now = Date.now()): void {
    const sanitized = parseResult(result)
    if (!sanitized) throw new Error('mobile Git commit result is invalid')
    const updated = this.db
      .prepare(
        `update mobile_git_commits set state='completed', response_json=?, updated_at=?, expires_at=?
         where commit_id=? and project_id=? and state='executing'`
      )
      .run(
        JSON.stringify(sanitized),
        now,
        now + MOBILE_GIT_COMMIT_RETENTION_MS,
        commitId,
        sanitized.projectId
      )
    if (updated.changes !== 1) throw new Error('mobile Git commit result could not be recorded')
  }
  deny(commitId: string, now = Date.now()): void {
    this.transition(commitId, 'denied', 'awaiting_approval', now)
  }
  markUnknown(commitId: string, now = Date.now()): void {
    this.db
      .prepare(
        `update mobile_git_commits set state='unknown', response_json=null, updated_at=?, expires_at=?
         where commit_id=? and state in ('awaiting_approval','executing','completed')`
      )
      .run(now, now + MOBILE_GIT_COMMIT_RETENTION_MS, commitId)
  }
  clearDevice(deviceId: string): void {
    this.db.prepare('delete from mobile_git_commits where device_id=?').run(deviceId)
  }
  expire(now = Date.now()): void {
    this.db.prepare('delete from mobile_git_commits where expires_at <= ?').run(now)
  }
  private find(
    deviceId: string,
    value: string,
    column: 'request_id' | 'commit_id' = 'request_id'
  ): MobileGitCommitReceipt | null {
    this.expire()
    const row = this.db
      .prepare(
        `select commit_id, project_id, binding_hash, state, approval_id, approval_expires_at, response_json
         from mobile_git_commits where device_id=? and ${column}=?`
      )
      .get(deviceId, value) as CommitRow | undefined
    return row ? receiptFromRow(row) : null
  }
  private transition(
    commitId: string,
    next: 'executing' | 'denied',
    expected: MobileGitCommitState,
    now: number
  ): void {
    const updated = this.db
      .prepare(
        `update mobile_git_commits set state=?, updated_at=?, expires_at=?
         where commit_id=? and state=?`
      )
      .run(next, now, now + MOBILE_GIT_COMMIT_RETENTION_MS, commitId, expected)
    if (updated.changes !== 1) throw new Error(`mobile Git commit cannot transition to ${next}`)
  }
}
interface CommitRow {
  commit_id: string
  project_id: string
  binding_hash: string
  state: string
  approval_id: string | null
  approval_expires_at: string | null
  response_json: string | null
}
function receiptFromRow(row: CommitRow): MobileGitCommitReceipt {
  const state = commitState(row.state)
  const approvalValid = Boolean(row.approval_id && validTime(row.approval_expires_at))
  const result = state === 'completed' ? parseResponse(row.response_json) : null
  return {
    commitId: row.commit_id,
    projectId: row.project_id,
    bindingHash: row.binding_hash,
    state:
      state === 'completed' && !result
        ? 'unknown'
        : state === 'awaiting_approval' && !approvalValid
          ? 'unknown'
          : state,
    approvalId: approvalValid ? row.approval_id : null,
    expiresAt: approvalValid ? row.approval_expires_at : null,
    result,
    isNew: false,
  }
}
function commitState(value: string): MobileGitCommitState {
  switch (value) {
    case 'awaiting_approval':
    case 'executing':
    case 'completed':
    case 'denied':
    case 'unknown':
      return value
    default:
      throw new Error('mobile Git commit receipt has an invalid state')
  }
}
function parseResponse(value: string | null): MobileGitCommitResult | null {
  if (!value) return null
  try {
    return parseResult(JSON.parse(value))
  } catch {
    return null
  }
}
function parseResult(value: unknown): MobileGitCommitResult | null {
  if (!isRecord(value) || Object.keys(value).length !== 4) return null
  const { receiptId, projectId, statusRevision, committedAt } = value
  if (
    !boundedString(receiptId) ||
    !boundedString(projectId) ||
    !boundedString(statusRevision) ||
    !validTime(committedAt)
  )
    return null
  return { receiptId, projectId, statusRevision, committedAt }
}
function assertBinding(binding: MobileGitCommitBinding): void {
  if (
    !boundedString(binding.deviceId) ||
    !boundedString(binding.requestId) ||
    !boundedString(binding.projectId) ||
    !boundedString(binding.expectedStatusRevision) ||
    !boundedString(binding.stagedSetDigest) ||
    !boundedString(binding.messageHash) ||
    binding.changeIds.length === 0 ||
    !binding.changeIds.every(boundedString)
  )
    throw new Error('mobile Git commit binding is invalid')
}
function assertApproval(approval: MobileGitCommitApproval): void {
  if (!boundedString(approval.approvalId) || !validTime(approval.expiresAt))
    throw new Error('mobile Git commit approval is invalid')
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
function boundedString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 512
}
function validTime(value: unknown): value is string {
  return boundedString(value) && Number.isFinite(Date.parse(value))
}
