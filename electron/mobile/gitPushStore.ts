import { createHash, randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'

const RETENTION_MS = 30 * 24 * 60 * 60_000

export interface MobileGitPushBinding {
  deviceId: string
  requestId: string
  projectId: string
  expectedStatusRevision: string
  branch: string
  commitId: string
}

export interface MobileGitPushApproval {
  approvalId: string
  expiresAt: string
}

export type MobileGitPushState =
  | 'awaiting_approval'
  | 'executing'
  | 'completed'
  | 'rejected'
  | 'denied'
  | 'unknown'

export interface MobileGitPushReceipt {
  pushId: string
  projectId: string
  branch: string
  commitId: string
  bindingHash: string
  state: MobileGitPushState
  approvalId: string | null
  expiresAt: string | null
  pushedAt: string | null
  isNew: boolean
}

export interface MobileGitPushRegistry {
  begin(binding: MobileGitPushBinding, approval: MobileGitPushApproval): MobileGitPushReceipt
  get(deviceId: string, requestId: string): MobileGitPushReceipt | null
  getById(deviceId: string, pushId: string): MobileGitPushReceipt | null
  markExecuting(pushId: string): void
  complete(pushId: string, pushedAt: string): void
  reject(pushId: string): void
  deny(pushId: string): void
  markUnknown(pushId: string): void
  clearDevice(deviceId: string): void
}

export class MobileGitPushBindingCollisionError extends Error {
  constructor() {
    super('mobile Git push request ID is already bound to a different request')
    this.name = 'MobileGitPushBindingCollisionError'
  }
}

export function canonicalGitPushBindingHash(binding: MobileGitPushBinding): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        binding.deviceId,
        binding.requestId,
        binding.projectId,
        binding.expectedStatusRevision,
        binding.branch,
        binding.commitId,
      ])
    )
    .digest('hex')
}

/** Durable record for a possible remote push. It is never replayed automatically. */
export class MobileGitPushStore implements MobileGitPushRegistry {
  constructor(private readonly db: Database.Database) {}

  begin(binding: MobileGitPushBinding, approval: MobileGitPushApproval): MobileGitPushReceipt {
    assertBinding(binding)
    assertApproval(approval)
    const now = Date.now()
    this.expire(now)
    const bindingHash = canonicalGitPushBindingHash(binding)
    const existing = this.find(binding.deviceId, binding.requestId)
    if (existing) {
      if (existing.bindingHash !== bindingHash) throw new MobileGitPushBindingCollisionError()
      return existing
    }
    const pushId = randomUUID()
    this.db
      .prepare(
        `insert into mobile_git_pushes(
        push_id, device_id, request_id, project_id, expected_status_revision,
        branch, commit_id, binding_hash, state, approval_id, approval_expires_at,
        created_at, updated_at, expires_at
      ) values (?, ?, ?, ?, ?, ?, ?, ?, 'awaiting_approval', ?, ?, ?, ?, ?)`
      )
      .run(
        pushId,
        binding.deviceId,
        binding.requestId,
        binding.projectId,
        binding.expectedStatusRevision,
        binding.branch,
        binding.commitId,
        bindingHash,
        approval.approvalId,
        approval.expiresAt,
        now,
        now,
        now + RETENTION_MS
      )
    const created = this.find(binding.deviceId, binding.requestId)
    if (!created) throw new Error('mobile Git push receipt was not created')
    return { ...created, isNew: true }
  }

  get(deviceId: string, requestId: string): MobileGitPushReceipt | null {
    return this.find(deviceId, requestId, 'request_id')
  }

  getById(deviceId: string, pushId: string): MobileGitPushReceipt | null {
    return this.find(deviceId, pushId, 'push_id')
  }

  markExecuting(pushId: string): void {
    this.transition(pushId, 'executing', 'awaiting_approval')
  }

  complete(pushId: string, pushedAt: string): void {
    if (!validTime(pushedAt)) throw new Error('mobile Git push completion time is invalid')
    this.transition(pushId, 'completed', 'executing', pushedAt)
  }

  reject(pushId: string): void {
    this.transition(pushId, 'rejected', 'executing')
  }

  deny(pushId: string): void {
    this.transition(pushId, 'denied', 'awaiting_approval')
  }

  markUnknown(pushId: string): void {
    this.db
      .prepare(
        `update mobile_git_pushes set state='unknown', updated_at=?, expires_at=?
       where push_id=? and state in ('awaiting_approval','executing','completed','rejected')`
      )
      .run(Date.now(), Date.now() + RETENTION_MS, pushId)
  }

  clearDevice(deviceId: string): void {
    this.db.prepare('delete from mobile_git_pushes where device_id=?').run(deviceId)
  }

  private find(
    deviceId: string,
    value: string,
    column: 'request_id' | 'push_id' = 'request_id'
  ): MobileGitPushReceipt | null {
    this.expire(Date.now())
    const row = this.db
      .prepare(
        `select push_id, project_id, branch, commit_id, binding_hash, state, approval_id, approval_expires_at, pushed_at
       from mobile_git_pushes where device_id=? and ${column}=?`
      )
      .get(deviceId, value) as PushRow | undefined
    return row ? projectRow(row) : null
  }

  private transition(
    pushId: string,
    next: Exclude<MobileGitPushState, 'awaiting_approval' | 'unknown'>,
    expected: MobileGitPushState,
    pushedAt: string | null = null
  ): void {
    const now = Date.now()
    const result = this.db
      .prepare(
        `update mobile_git_pushes set state=?, pushed_at=?, updated_at=?, expires_at=?
       where push_id=? and state=?`
      )
      .run(next, pushedAt, now, now + RETENTION_MS, pushId, expected)
    if (result.changes !== 1) throw new Error(`mobile Git push cannot transition to ${next}`)
  }

  private expire(now: number): void {
    this.db.prepare('delete from mobile_git_pushes where expires_at <= ?').run(now)
  }
}

interface PushRow {
  push_id: string
  project_id: string
  branch: string
  commit_id: string
  binding_hash: string
  state: string
  approval_id: string | null
  approval_expires_at: string | null
  pushed_at: string | null
}

function projectRow(row: PushRow): MobileGitPushReceipt {
  const state = parseState(row.state)
  const approvalValid = Boolean(row.approval_id && validTime(row.approval_expires_at))
  const pushedAt = state === 'completed' && validTime(row.pushed_at) ? row.pushed_at : null
  return {
    pushId: row.push_id,
    projectId: row.project_id,
    branch: row.branch,
    commitId: row.commit_id,
    bindingHash: row.binding_hash,
    state: state === 'completed' && !pushedAt ? 'unknown' : state,
    approvalId: state === 'awaiting_approval' && approvalValid ? row.approval_id : null,
    expiresAt: state === 'awaiting_approval' && approvalValid ? row.approval_expires_at : null,
    pushedAt,
    isNew: false,
  }
}

function parseState(value: string): MobileGitPushState {
  switch (value) {
    case 'awaiting_approval':
    case 'executing':
    case 'completed':
    case 'rejected':
    case 'denied':
    case 'unknown':
      return value
    default:
      throw new Error('mobile Git push receipt has an invalid state')
  }
}

function assertBinding(value: MobileGitPushBinding): void {
  if (
    ![
      value.deviceId,
      value.requestId,
      value.projectId,
      value.expectedStatusRevision,
      value.branch,
      value.commitId,
    ].every(bounded)
  )
    throw new Error('mobile Git push binding is invalid')
}

function assertApproval(value: MobileGitPushApproval): void {
  if (!bounded(value.approvalId) || !validTime(value.expiresAt))
    throw new Error('mobile Git push approval is invalid')
}

function bounded(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 512
}
function validTime(value: string | null): value is string {
  return typeof value === 'string' && Number.isFinite(new Date(value).getTime())
}
