import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import {
  type ImprovementCycle,
  type ImprovementFinding,
  type ImprovementFindingStatus,
  type ImprovementSettings,
  improvementCycleSchema,
  improvementFindingSchema,
  improvementSettingsSchema,
} from '../../src/lib/improvement'
import { hashContent, parseStored, timestamp } from './improvementData'
import { ImprovementDiscoveryStore } from './improvementDiscovery'
import { ImprovementEvidenceStore } from './improvementEvidence'
import { ImprovementResearchStore } from './improvementResearch'

export class ImprovementStore {
  private readonly db: Database.Database
  private ftsAvailable = false
  private readonly evidence: ImprovementEvidenceStore
  readonly discovery: ImprovementDiscoveryStore
  readonly research: ImprovementResearchStore

  constructor(dbPath: string) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true })
    this.db = new Database(dbPath)
    this.db.pragma('journal_mode = WAL')
    this.db.pragma('foreign_keys = ON')
    this.db.exec(`
      create table if not exists improvement_settings (project_id text primary key, value_json text not null, updated_at text not null);
      create table if not exists improvement_evidence (id text primary key, uri text not null unique, project_id text, content_hash text not null, value_json text not null, created_at text not null);
      create table if not exists improvement_findings (id text primary key, project_id text not null, status text not null, content_hash text not null, value_json text not null, updated_at text not null, unique(project_id, content_hash));
      create table if not exists improvement_finding_revisions (finding_id text not null, revision integer not null, value_json text not null, created_at text not null, primary key(finding_id, revision));
      create table if not exists improvement_cycles (id text primary key, finding_id text not null, project_id text not null, status text not null, value_json text not null, updated_at text not null);
      create table if not exists improvement_special_sessions (role text primary key, session_path text, updated_at text not null);
      create index if not exists idx_improvement_findings_project on improvement_findings(project_id, updated_at desc);
      create index if not exists idx_improvement_cycles_project on improvement_cycles(project_id, updated_at desc);
    `)
    try {
      this.db.exec(
        'create virtual table if not exists improvement_evidence_fts using fts5(evidence_id unindexed, project_id unindexed, text)'
      )
      this.ftsAvailable = true
    } catch {
      this.ftsAvailable = false
    }
    this.evidence = new ImprovementEvidenceStore(this.db, this.ftsAvailable)
    this.discovery = new ImprovementDiscoveryStore(this.db)
    this.research = new ImprovementResearchStore(this.db)
  }

  close(): void {
    this.db.close()
  }

  controlSessionPath(): string | null {
    const row = this.db
      .prepare('select session_path from improvement_special_sessions where role = ?')
      .get('self_improvement') as { session_path: string | null } | undefined
    return row?.session_path ?? null
  }

  setControlSessionPath(sessionPath: string): void {
    this.db
      .prepare(
        'insert into improvement_special_sessions(role, session_path, updated_at) values (?, ?, ?) on conflict(role) do update set session_path=excluded.session_path, updated_at=excluded.updated_at'
      )
      .run('self_improvement', sessionPath, timestamp())
  }

  settings(projectId: string, projectPath: string): ImprovementSettings {
    const existing = parseStored(
      improvementSettingsSchema,
      this.db
        .prepare('select value_json from improvement_settings where project_id = ?')
        .get(projectId)
    )
    if (existing) return existing
    const setting = improvementSettingsSchema.parse({
      projectId,
      projectPath,
      indexLocally: true,
      allowProviderExcerpts: false,
      targetEligible: false,
      automationUnlocked: false,
      cleanShadowCycles: 0,
      analysisBudgetPerDay: 6,
      revision: 1,
      updatedAt: timestamp(),
    })
    this.writeSettings(setting)
    return setting
  }

  updateSettings(
    projectId: string,
    projectPath: string,
    expectedRevision: number | undefined,
    patch: Partial<
      Pick<ImprovementSettings, 'allowProviderExcerpts' | 'targetEligible' | 'analysisBudgetPerDay'>
    >
  ): ImprovementSettings {
    const current = this.settings(projectId, projectPath)
    if (expectedRevision && current.revision !== expectedRevision)
      throw new Error('Improvement settings changed in another view. Refresh and try again.')
    const next = improvementSettingsSchema.parse({
      ...current,
      ...patch,
      revision: current.revision + 1,
      updatedAt: timestamp(),
    })
    this.writeSettings(next)
    return next
  }

  recordEvidence(input: Parameters<ImprovementEvidenceStore['record']>[0]) {
    return this.evidence.record(input)
  }

  findEvidence(uri: string) {
    return this.evidence.find(uri)
  }

  findEvidenceMany(uris: readonly string[]) {
    return this.evidence.findMany(uris)
  }

  searchEvidence(query: string, projectId?: string) {
    return this.evidence.search(query, projectId)
  }

  findFinding(id: string): ImprovementFinding | null {
    return parseStored(
      improvementFindingSchema,
      this.db.prepare('select value_json from improvement_findings where id = ?').get(id)
    )
  }

  findFindingRevision(id: string, revision: number): ImprovementFinding | null {
    return parseStored(
      improvementFindingSchema,
      this.db
        .prepare(
          'select value_json from improvement_finding_revisions where finding_id = ? and revision = ?'
        )
        .get(id, revision)
    )
  }

  createFinding(
    input: Omit<
      ImprovementFinding,
      | 'id'
      | 'projectId'
      | 'status'
      | 'contentHash'
      | 'revision'
      | 'rejectionReason'
      | 'createdAt'
      | 'updatedAt'
    > & { projectId: string }
  ): ImprovementFinding {
    const contentHash = hashContent(
      [
        input.title,
        input.claim,
        input.reproduction,
        input.targetMetric,
        ...input.evidenceUris,
      ].join('\n')
    )
    const duplicate = parseStored(
      improvementFindingSchema,
      this.db
        .prepare(
          'select value_json from improvement_findings where project_id = ? and content_hash = ?'
        )
        .get(input.projectId, contentHash)
    )
    if (duplicate) return duplicate
    const finding = improvementFindingSchema.parse({
      ...input,
      id: randomUUID(),
      status: 'pending',
      contentHash,
      revision: 1,
      rejectionReason: null,
      createdAt: timestamp(),
      updatedAt: timestamp(),
    })
    this.writeFinding(finding)
    return finding
  }

  listFindings(): ImprovementFinding[] {
    return (
      this.db
        .prepare('select value_json from improvement_findings order by updated_at desc')
        .all() as unknown[]
    ).flatMap((row) => {
      const value = parseStored(improvementFindingSchema, row)
      return value ? [value] : []
    })
  }

  setFindingStatus(
    id: string,
    expectedRevision: number,
    status: ImprovementFindingStatus,
    rejectionReason?: string
  ): ImprovementFinding {
    const current = parseStored(
      improvementFindingSchema,
      this.db.prepare('select value_json from improvement_findings where id = ?').get(id)
    )
    if (!current) throw new Error('Improvement finding no longer exists.')
    if (current.revision !== expectedRevision)
      throw new Error('Improvement finding changed in another view. Refresh and try again.')
    const next = improvementFindingSchema.parse({
      ...current,
      status,
      rejectionReason: status === 'rejected' ? (rejectionReason ?? null) : null,
      revision: current.revision + 1,
      updatedAt: timestamp(),
    })
    this.writeFinding(next)
    return next
  }

  createCycle(
    input: Omit<
      ImprovementCycle,
      'id' | 'status' | 'candidateBranch' | 'resultSummary' | 'revision' | 'createdAt' | 'updatedAt'
    >
  ): ImprovementCycle {
    const duplicate = this.listCycles().find(
      (cycle) =>
        cycle.findingId === input.findingId &&
        cycle.baselineSha === input.baselineSha &&
        cycle.evidenceBundleHash === input.evidenceBundleHash &&
        ['queued', 'running', 'evaluating', 'shadow_review', 'staged'].includes(cycle.status)
    )
    if (duplicate) return duplicate
    const cycle = improvementCycleSchema.parse({
      ...input,
      id: randomUUID(),
      status: 'queued',
      candidateBranch: null,
      resultSummary: null,
      revision: 1,
      createdAt: timestamp(),
      updatedAt: timestamp(),
    })
    this.db
      .prepare(
        'insert into improvement_cycles(id, finding_id, project_id, status, value_json, updated_at) values (?, ?, ?, ?, ?, ?)'
      )
      .run(
        cycle.id,
        cycle.findingId,
        cycle.projectId,
        cycle.status,
        JSON.stringify(cycle),
        cycle.updatedAt
      )
    return cycle
  }

  findCycle(id: string): ImprovementCycle | null {
    return parseStored(
      improvementCycleSchema,
      this.db.prepare('select value_json from improvement_cycles where id = ?').get(id)
    )
  }

  listCycles(): ImprovementCycle[] {
    return (
      this.db
        .prepare('select value_json from improvement_cycles order by updated_at desc')
        .all() as unknown[]
    ).flatMap((row) => {
      const value = parseStored(improvementCycleSchema, row)
      return value ? [value] : []
    })
  }

  private writeSettings(settings: ImprovementSettings): void {
    this.db
      .prepare(
        'insert into improvement_settings(project_id, value_json, updated_at) values (?, ?, ?) on conflict(project_id) do update set value_json=excluded.value_json, updated_at=excluded.updated_at'
      )
      .run(settings.projectId, JSON.stringify(settings), settings.updatedAt)
  }

  private writeFinding(finding: ImprovementFinding): void {
    const tx = this.db.transaction(() => {
      this.db
        .prepare(
          'insert into improvement_findings(id, project_id, status, content_hash, value_json, updated_at) values (?, ?, ?, ?, ?, ?) on conflict(id) do update set status=excluded.status, content_hash=excluded.content_hash, value_json=excluded.value_json, updated_at=excluded.updated_at'
        )
        .run(
          finding.id,
          finding.projectId,
          finding.status,
          finding.contentHash,
          JSON.stringify(finding),
          finding.updatedAt
        )
      this.db
        .prepare(
          'insert or replace into improvement_finding_revisions(finding_id, revision, value_json, created_at) values (?, ?, ?, ?)'
        )
        .run(finding.id, finding.revision, JSON.stringify(finding), finding.updatedAt)
    })
    tx()
  }
}
