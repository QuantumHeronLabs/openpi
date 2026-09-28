import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import type { MobileThread, MobileThreadMode } from '../../src/lib/mobile'
import {
  type MobileOperationalReceipt,
  mobileOperationalReceiptSchema,
} from '../../src/lib/mobile/v2Types'
import { MobileGitCommitStore } from './gitCommitStore'
import { MobileGitMutationStore } from './gitMutationStore'
import { MobileGitPushStore } from './gitPushStore'
import { MobileResourceStore } from './resourceStore'
import { MobileSaveStore } from './saveStore'
import { MobileScopeStore } from './scopeStore'
import { MOBILE_STORE_SCHEMA } from './storeSchema'

export interface MobileDevice {
  deviceId: string
  displayName: string
  scopes: string[]
  revoked: boolean
  lastSeenAt: string | null
}

export interface MobileApprovalKey {
  deviceId: string
  keyId: string
  publicKey: string
  registeredAt: string
}

export interface MobileProjectRef {
  projectId: string
  workspacePath: string
  displayName: string
  executionKind?: 'local' | 'ssh_workspace' | 'persistent_runner' | 'unavailable'
  available?: boolean
  canCreate?: boolean
  canCreateWorktree?: boolean
  lastActivityAt?: string | null
  branch?: string | null
  dirtyState?: 'clean' | 'modified' | 'unknown'
  activeSessionCount?: number
  attentionCount?: number
  createIntents?: Array<'ask' | 'plan' | 'run'>
}

export interface MobileThreadRef {
  threadId: string
  projectId: string
  sessionPath: string
  sessionId: string
  title: string
  updatedAt: string
  mode?: MobileThreadMode
  parentThreadId?: string
  lifecycle?: MobileThread['lifecycle']
  activity?: MobileThread['activity']
  reviewSummary?: MobileThread['reviewSummary']
}

export type MobileRequestLedgerState = 'pending' | 'completed' | 'uncertain'

export interface MobileRequestLedgerEntry {
  state: MobileRequestLedgerState
  response: unknown | null
}

interface TicketRow {
  ticket_hash: string
  expires_at: number
}

function digest(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest()
}

function equalDigest(left: string, right: string): boolean {
  const a = digest(left)
  const b = digest(right)
  return a.length === b.length && timingSafeEqual(a, b)
}

export class MobileStore {
  private readonly db: Database.Database
  readonly scopes: MobileScopeStore
  readonly resources: MobileResourceStore
  readonly saves: MobileSaveStore
  readonly gitMutations: MobileGitMutationStore
  readonly gitCommits: MobileGitCommitStore
  readonly gitPushes: MobileGitPushStore

  constructor(dbPath: string) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true })
    this.db = new Database(dbPath)
    this.db.pragma('journal_mode = WAL')
    this.db.pragma('foreign_keys = ON')
    this.db.exec(MOBILE_STORE_SCHEMA)
    this.scopes = new MobileScopeStore(this.db)
    this.resources = new MobileResourceStore(this.db)
    this.saves = new MobileSaveStore(this.db)
    this.gitMutations = new MobileGitMutationStore(this.db)
    this.gitCommits = new MobileGitCommitStore(this.db)
    this.gitPushes = new MobileGitPushStore(this.db)
    try {
      this.db.exec("alter table mobile_threads add column mode text not null default 'ask'")
    } catch {
      // Existing databases already have the mode column.
    }
    this.migrateThreadModes()
    try {
      this.db.exec('alter table mobile_threads add column parent_thread_id text')
    } catch {
      // Existing databases already have the parent relationship column.
    }
  }

  close(): void {
    this.db.close()
  }

  beginRequest(
    deviceId: string,
    requestId: string,
    now = Date.now()
  ): MobileRequestLedgerEntry | null {
    this.purgeRequestLedger(now)
    const row = this.db
      .prepare(
        'select state, response_json from mobile_request_ledger where device_id = ? and request_id = ?'
      )
      .get(deviceId, requestId) as
      | { state: MobileRequestLedgerState; response_json: string | null }
      | undefined
    if (row)
      return {
        state: row.state,
        response: row.response_json ? JSON.parse(row.response_json) : null,
      }
    this.db
      .prepare(`insert into mobile_request_ledger(device_id, request_id, state, created_at, expires_at)
        values (?, ?, 'pending', ?, ?)`)
      .run(deviceId, requestId, now, now + 24 * 60 * 60_000)
    return null
  }

  completeRequest(deviceId: string, requestId: string, response: unknown, now = Date.now()): void {
    this.db
      .prepare(`update mobile_request_ledger set state='completed', response_json=?, expires_at=?
        where device_id=? and request_id=?`)
      .run(JSON.stringify(response), now + 10 * 60_000, deviceId, requestId)
  }

  markRequestUncertain(deviceId: string, requestId: string, now = Date.now()): void {
    this.db
      .prepare(`update mobile_request_ledger set state='uncertain', response_json=null, expires_at=?
        where device_id=? and request_id=?`)
      .run(now + 24 * 60 * 60_000, deviceId, requestId)
  }

  private purgeRequestLedger(now = Date.now()): void {
    this.db.prepare('delete from mobile_request_ledger where expires_at < ?').run(now)
  }

  hostId(): string {
    const row = this.db.prepare('select value from mobile_meta where key = ?').get('host_id') as
      | { value: string }
      | undefined
    if (row?.value) return row.value
    const value = randomUUID()
    this.db.prepare('insert into mobile_meta(key, value) values (?, ?)').run('host_id', value)
    return value
  }

  createTicket(ttlMs: number): { ticket: string; expiresAt: Date } {
    this.purgeTickets()
    const ticket = randomBytes(32).toString('base64url')
    const expiresAt = new Date(Date.now() + ttlMs)
    this.db
      .prepare('insert into mobile_tickets(ticket_hash, expires_at) values (?, ?)')
      .run(digest(ticket).toString('hex'), expiresAt.getTime())
    return { ticket, expiresAt }
  }

  consumeTicket(ticket: string): boolean {
    this.purgeTickets()
    const rows = this.db
      .prepare('select ticket_hash, expires_at from mobile_tickets')
      .all() as TicketRow[]
    const row = rows.find((candidate) =>
      equalDigest(candidate.ticket_hash, digest(ticket).toString('hex'))
    )
    if (!row || row.expires_at < Date.now()) return false
    this.db.prepare('delete from mobile_tickets where ticket_hash = ?').run(row.ticket_hash)
    return true
  }

  hasTicket(ticket: string): boolean {
    this.purgeTickets()
    const hash = digest(ticket).toString('hex')
    const rows = this.db
      .prepare('select ticket_hash, expires_at from mobile_tickets')
      .all() as TicketRow[]
    return rows.some((row) => row.expires_at >= Date.now() && equalDigest(row.ticket_hash, hash))
  }

  createDevice(
    displayName: string,
    scopes: string[]
  ): { device: MobileDevice; credential: string } {
    return this.createDeviceWithCredential(
      displayName,
      scopes,
      randomBytes(32).toString('base64url')
    )
  }

  createDeviceWithCredential(
    displayName: string,
    scopes: string[],
    credential: string,
    deviceId: string = randomUUID()
  ): { device: MobileDevice; credential: string } {
    const now = new Date().toISOString()
    this.db
      .prepare(`insert into mobile_devices(device_id, display_name, credential_hash, scopes_json, created_at)
      values (?, ?, ?, ?, ?)`)
      .run(
        deviceId,
        displayName.slice(0, 128),
        digest(credential).toString('hex'),
        JSON.stringify(scopes),
        now
      )
    return {
      device: {
        deviceId,
        displayName: displayName.slice(0, 128),
        scopes,
        revoked: false,
        lastSeenAt: null,
      },
      credential,
    }
  }

  authenticate(credential: string): MobileDevice | null {
    const rows = this.db.prepare('select * from mobile_devices').all() as Array<{
      device_id: string
      display_name: string
      credential_hash: string
      scopes_json: string
      last_seen_at: string | null
      revoked_at: string | null
    }>
    const hash = digest(credential).toString('hex')
    const row = rows.find((candidate) => equalDigest(candidate.credential_hash, hash))
    if (!row || row.revoked_at)
      return row
        ? {
            deviceId: row.device_id,
            displayName: row.display_name,
            scopes: JSON.parse(row.scopes_json) as string[],
            revoked: true,
            lastSeenAt: row.last_seen_at,
          }
        : null
    const lastSeenAt = new Date().toISOString()
    this.db
      .prepare('update mobile_devices set last_seen_at = ? where device_id = ?')
      .run(lastSeenAt, row.device_id)
    return {
      deviceId: row.device_id,
      displayName: row.display_name,
      scopes: JSON.parse(row.scopes_json) as string[],
      revoked: false,
      lastSeenAt,
    }
  }

  revoke(deviceId: string): void {
    this.db
      .prepare('update mobile_devices set revoked_at = ? where device_id = ?')
      .run(new Date().toISOString(), deviceId)
  }

  listDevices(): MobileDevice[] {
    const rows = this.db
      .prepare('select * from mobile_devices order by created_at desc')
      .all() as Array<{
      device_id: string
      display_name: string
      scopes_json: string
      last_seen_at: string | null
      revoked_at: string | null
    }>
    return rows.map((row) => ({
      deviceId: row.device_id,
      displayName: row.display_name,
      scopes: JSON.parse(row.scopes_json) as string[],
      revoked: Boolean(row.revoked_at),
      lastSeenAt: row.last_seen_at,
    }))
  }

  registerApprovalKey(deviceId: string, keyId: string, publicKey: string): MobileApprovalKey {
    const registeredAt = new Date().toISOString()
    this.db
      .prepare(
        `insert into mobile_approval_keys(device_id, key_id, public_key, registered_at)
         values (?, ?, ?, ?)
         on conflict(device_id) do update set key_id=excluded.key_id,
           public_key=excluded.public_key, registered_at=excluded.registered_at`
      )
      .run(deviceId, keyId.slice(0, 128), publicKey, registeredAt)
    return { deviceId, keyId: keyId.slice(0, 128), publicKey, registeredAt }
  }

  getApprovalKey(deviceId: string): MobileApprovalKey | null {
    const row = this.db
      .prepare(
        'select device_id, key_id, public_key, registered_at from mobile_approval_keys where device_id = ?'
      )
      .get(deviceId) as
      | {
          device_id: string
          key_id: string
          public_key: string
          registered_at: string
        }
      | undefined
    return row
      ? {
          deviceId: row.device_id,
          keyId: row.key_id,
          publicKey: row.public_key,
          registeredAt: row.registered_at,
        }
      : null
  }

  clearApprovalKey(deviceId: string): void {
    this.db.prepare('delete from mobile_approval_keys where device_id = ?').run(deviceId)
  }

  ensureProject(workspacePath: string, displayName: string): MobileProjectRef {
    const row = this.db
      .prepare(
        'select project_id, workspace_path, display_name from mobile_projects where workspace_path = ?'
      )
      .get(workspacePath) as
      | { project_id: string; workspace_path: string; display_name: string }
      | undefined
    if (row)
      return {
        projectId: row.project_id,
        workspacePath: row.workspace_path,
        displayName: row.display_name,
      }
    const projectId = randomUUID()
    this.db
      .prepare(
        'insert into mobile_projects(project_id, workspace_path, display_name) values (?, ?, ?)'
      )
      .run(projectId, workspacePath, displayName.slice(0, 256))
    return { projectId, workspacePath, displayName: displayName.slice(0, 256) }
  }

  listProjects(): MobileProjectRef[] {
    const rows = this.db
      .prepare(
        'select project_id, workspace_path, display_name from mobile_projects order by display_name collate nocase'
      )
      .all() as Array<{ project_id: string; workspace_path: string; display_name: string }>
    return rows.map((row) => ({
      projectId: row.project_id,
      workspacePath: row.workspace_path,
      displayName: row.display_name,
    }))
  }

  ensureThread(input: Omit<MobileThreadRef, 'threadId'>): MobileThreadRef {
    const row = this.db
      .prepare(
        'select thread_id, mode, parent_thread_id from mobile_threads where session_path = ?'
      )
      .get(input.sessionPath) as
      | { thread_id: string; mode?: MobileThreadMode; parent_thread_id?: string | null }
      | undefined
    const threadId = row?.thread_id ?? randomUUID()
    const mode = row?.mode ?? input.mode ?? 'ask'
    const parentThreadId = row?.parent_thread_id ?? input.parentThreadId
    this.db
      .prepare(`insert into mobile_threads(thread_id, project_id, session_path, session_id, title, updated_at, mode, parent_thread_id)
      values (?, ?, ?, ?, ?, ?, ?, ?) on conflict(session_path) do update set project_id=excluded.project_id,
      session_id=excluded.session_id, title=excluded.title, updated_at=excluded.updated_at,
      parent_thread_id=coalesce(excluded.parent_thread_id, mobile_threads.parent_thread_id)`)
      .run(
        threadId,
        input.projectId,
        input.sessionPath,
        input.sessionId,
        input.title.slice(0, 256),
        input.updatedAt,
        mode,
        parentThreadId ?? null
      )
    return {
      ...input,
      threadId,
      title: input.title.slice(0, 256),
      mode,
      ...(parentThreadId ? { parentThreadId } : {}),
    }
  }

  getThread(threadId: string): MobileThreadRef | null {
    const row = this.db.prepare('select * from mobile_threads where thread_id = ?').get(threadId) as
      | {
          thread_id: string
          project_id: string
          session_path: string
          session_id: string
          title: string
          updated_at: string
          mode: MobileThreadMode
          parent_thread_id?: string | null
        }
      | undefined
    return row
      ? {
          threadId: row.thread_id,
          projectId: row.project_id,
          sessionPath: row.session_path,
          sessionId: row.session_id,
          title: row.title,
          updatedAt: row.updated_at,
          mode: row.mode,
          ...(row.parent_thread_id ? { parentThreadId: row.parent_thread_id } : {}),
        }
      : null
  }

  getThreadBySessionPath(sessionPath: string): MobileThreadRef | null {
    const row = this.db
      .prepare('select * from mobile_threads where session_path = ?')
      .get(sessionPath) as
      | {
          thread_id: string
          project_id: string
          session_path: string
          session_id: string
          title: string
          updated_at: string
          mode: MobileThreadMode
          parent_thread_id?: string | null
        }
      | undefined
    return row
      ? {
          threadId: row.thread_id,
          projectId: row.project_id,
          sessionPath: row.session_path,
          sessionId: row.session_id,
          title: row.title,
          updatedAt: row.updated_at,
          mode: row.mode,
          ...(row.parent_thread_id ? { parentThreadId: row.parent_thread_id } : {}),
        }
      : null
  }

  listThreads(projectId: string): MobileThreadRef[] {
    const rows = this.db
      .prepare('select * from mobile_threads where project_id = ? order by updated_at desc')
      .all(projectId) as Array<{
      thread_id: string
      project_id: string
      session_path: string
      session_id: string
      title: string
      updated_at: string
      mode: MobileThreadMode
      parent_thread_id?: string | null
    }>
    return rows.map((row) => ({
      threadId: row.thread_id,
      projectId: row.project_id,
      sessionPath: row.session_path,
      sessionId: row.session_id,
      title: row.title,
      updatedAt: row.updated_at,
      mode: row.mode,
      ...(row.parent_thread_id ? { parentThreadId: row.parent_thread_id } : {}),
    }))
  }

  saveOperationalReceipt(receipt: MobileOperationalReceipt): void {
    const sanitized = mobileOperationalReceiptSchema.parse(receipt)
    this.db.transaction(() => {
      this.db
        .prepare(
          `insert or replace into mobile_operational_receipts
           (receipt_id, project_id, thread_id, at, payload_json) values (?, ?, ?, ?, ?)`
        )
        .run(
          sanitized.receiptId,
          sanitized.projectId,
          sanitized.threadId,
          sanitized.at,
          JSON.stringify(sanitized)
        )
      this.db
        .prepare(
          `delete from mobile_operational_receipts where receipt_id in
           (select receipt_id from mobile_operational_receipts order by at desc limit -1 offset 200)`
        )
        .run()
      this.db
        .prepare(
          `delete from mobile_operational_receipts where receipt_id in
           (select receipt_id from mobile_operational_receipts where project_id = ?
            order by at desc limit -1 offset 50)`
        )
        .run(sanitized.projectId)
    })()
  }

  listOperationalReceipts(
    projectId?: string,
    threadId?: string,
    cursor = 0,
    limit = 50
  ): MobileOperationalReceipt[] {
    const boundedCursor = Math.max(0, cursor)
    const boundedLimit = Math.min(50, Math.max(1, limit))
    const rows = this.db
      .prepare(
        `select payload_json from mobile_operational_receipts
         where (? is null or project_id = ?) and (? is null or thread_id = ?)
         order by at desc limit ? offset ?`
      )
      .all(
        projectId ?? null,
        projectId ?? null,
        threadId ?? null,
        threadId ?? null,
        boundedLimit,
        boundedCursor
      ) as Array<{
      payload_json: string
    }>
    return rows.flatMap((row) => {
      try {
        const parsed = mobileOperationalReceiptSchema.safeParse(JSON.parse(row.payload_json))
        return parsed.success ? [parsed.data] : []
      } catch {
        return []
      }
    })
  }

  setThreadMode(sessionPath: string, mode: MobileThreadMode): void {
    this.db
      .prepare('update mobile_threads set mode = ? where session_path = ?')
      .run(mode, sessionPath)
  }

  private migrateThreadModes(): void {
    const row = this.db
      .prepare("select sql from sqlite_master where type='table' and name='mobile_threads'")
      .get() as { sql?: string } | undefined
    if (!row?.sql || row.sql.includes("'goal'")) return
    this.db.transaction(() => {
      this.db.exec('alter table mobile_threads rename to mobile_threads_legacy')
      this.db.exec(`
        create table mobile_threads (
          thread_id text primary key, project_id text not null, session_path text not null unique,
          session_id text not null, title text not null, updated_at text not null,
          mode text not null default 'ask' check(mode in ('ask','plan','goal','side')),
          parent_thread_id text,
          foreign key(project_id) references mobile_projects(project_id) on delete cascade
        )`)
      this.db.exec(`
        insert into mobile_threads(thread_id, project_id, session_path, session_id, title, updated_at, mode, parent_thread_id)
        select thread_id, project_id, session_path, session_id, title, updated_at,
          case when mode in ('ask','plan','goal','side') then mode else 'ask' end,
          null
        from mobile_threads_legacy`)
      this.db.exec('drop table mobile_threads_legacy')
    })()
  }

  pruneThreads(sessionPaths: ReadonlySet<string>): void {
    const rows = this.db.prepare('select session_path from mobile_threads').all() as Array<{
      session_path: string
    }>
    const remove = rows
      .map((row) => row.session_path)
      .filter((sessionPath) => !sessionPaths.has(sessionPath))
    if (remove.length === 0) return
    const deleteThread = this.db.prepare('delete from mobile_threads where session_path = ?')
    this.db.transaction(() => {
      for (const sessionPath of remove) deleteThread.run(sessionPath)
    })()
  }

  private purgeTickets(): void {
    this.db.prepare('delete from mobile_tickets where expires_at < ?').run(Date.now())
  }
}
