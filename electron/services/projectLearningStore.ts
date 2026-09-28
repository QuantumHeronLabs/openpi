import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import {
  type MemoryStatus,
  type ProjectMemory,
  type ProjectSkillProposal,
  projectMemorySchema,
  projectSkillProposalSchema,
  type RecallMatch,
} from '../../src/lib/projectLearning'

interface JsonRow {
  value_json: string
}

export class ProjectLearningStore {
  private readonly db: Database.Database
  private ftsAvailable = false

  constructor(dbPath: string) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true })
    this.db = new Database(dbPath)
    this.db.pragma('journal_mode = WAL')
    this.db.exec(`
      create table if not exists project_memory (id text primary key, project_id text not null, status text not null, content_hash text not null, value_json text not null, updated_at text not null, unique(project_id, content_hash));
      create table if not exists project_memory_revisions (memory_id text not null, revision integer not null, value_json text not null, created_at text not null, primary key(memory_id, revision));
      create table if not exists project_skills (id text primary key, project_id text not null, status text not null, content_hash text not null, value_json text not null, updated_at text not null, unique(project_id, content_hash));
      create table if not exists project_skill_revisions (skill_id text not null, revision integer not null, value_json text not null, created_at text not null, primary key(skill_id, revision));
      create table if not exists project_learning_usage (memory_id text not null, retrieved_at text not null);
      create index if not exists idx_project_memory_project on project_memory(project_id, updated_at desc);
      create index if not exists idx_project_skills_project on project_skills(project_id, updated_at desc);
    `)
    try {
      this.db.exec(
        'create virtual table if not exists project_memory_fts using fts5(memory_id unindexed, project_id unindexed, text)'
      )
      this.ftsAvailable = true
    } catch {
      this.ftsAvailable = false
    }
  }

  close(): void {
    this.db.close()
  }

  listMemory(projectId: string): ProjectMemory[] {
    return this.db
      .prepare(
        'select value_json from project_memory where project_id = ? order by updated_at desc'
      )
      .all(projectId)
      .flatMap(parseMemory)
  }

  listSkills(projectId: string): ProjectSkillProposal[] {
    return this.db
      .prepare(
        'select value_json from project_skills where project_id = ? order by updated_at desc'
      )
      .all(projectId)
      .flatMap(parseSkill)
  }

  createMemory(
    input: Omit<
      ProjectMemory,
      | 'id'
      | 'contentHash'
      | 'revision'
      | 'createdAt'
      | 'updatedAt'
      | 'approvedAt'
      | 'rejectionReason'
      | 'status'
      | 'supersedesId'
    >
  ): ProjectMemory {
    const now = new Date().toISOString()
    const memory = projectMemorySchema.parse({
      ...input,
      id: randomUUID(),
      status: 'pending',
      contentHash: memoryHash(input),
      revision: 1,
      supersedesId: null,
      rejectionReason: null,
      approvedAt: null,
      createdAt: now,
      updatedAt: now,
    })
    const existing = this.findByHash(memory.projectId, memory.contentHash)
    if (existing) return existing
    this.writeMemory(memory)
    return memory
  }

  updateMemory(
    projectId: string,
    id: string,
    expectedRevision: number,
    patch: Partial<Pick<ProjectMemory, 'kind' | 'title' | 'body' | 'tags' | 'confidence'>>
  ): ProjectMemory {
    const current = this.requireMemory(projectId, id, expectedRevision)
    const edited = projectMemorySchema.parse({
      ...current,
      ...patch,
      contentHash: memoryHash({ ...current, ...patch }),
      status: current.status === 'approved' ? 'pending' : current.status,
      approvedAt: current.status === 'approved' ? null : current.approvedAt,
      revision: current.revision + 1,
      updatedAt: new Date().toISOString(),
    })
    const duplicate = this.findByHash(edited.projectId, edited.contentHash)
    if (duplicate && duplicate.id !== edited.id) return duplicate
    this.writeMemory(edited)
    return edited
  }

  setMemoryStatus(
    projectId: string,
    id: string,
    expectedRevision: number,
    status: MemoryStatus,
    reason?: string
  ): ProjectMemory {
    const current = this.requireMemory(projectId, id, expectedRevision)
    const next = projectMemorySchema.parse({
      ...current,
      status,
      rejectionReason: status === 'rejected' ? (reason ?? null) : null,
      approvedAt: status === 'approved' ? new Date().toISOString() : null,
      revision: current.revision + 1,
      updatedAt: new Date().toISOString(),
    })
    this.writeMemory(next)
    return next
  }

  search(
    projectId: string,
    query: string,
    kinds: readonly ProjectMemory['kind'][],
    limit: number
  ): RecallMatch[] {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean)
    const approved = this.listMemory(projectId).filter(
      (item) => item.status === 'approved' && (!kinds.length || kinds.includes(item.kind))
    )
    const ftsIds =
      this.ftsAvailable && words.length
        ? this.db
            .prepare(
              'select memory_id from project_memory_fts where project_id = ? and project_memory_fts match ? order by bm25(project_memory_fts) limit ?'
            )
            .all(projectId, words.map((word) => `"${word.replace(/"/g, '')}"`).join(' AND '), limit)
            .flatMap((row) => (isMemoryIdRow(row) ? [row.memory_id] : []))
        : []
    const ordered = ftsIds.length
      ? ftsIds.flatMap((id) => approved.filter((item) => item.id === id))
      : approved
          .map((item) => ({ item, score: score(item, words) }))
          .filter((item) => item.score > 0)
          .sort((a, b) => b.score - a.score || b.item.updatedAt.localeCompare(a.item.updatedAt))
          .map(({ item }) => item)
    const matches = ordered.slice(0, limit).map((item) => ({
      id: item.id,
      revision: item.revision,
      kind: item.kind,
      title: item.title,
      body: item.body,
      confidence: item.confidence,
      evidenceUris: item.evidenceUris,
    }))
    const bounded: RecallMatch[] = []
    let total = 2
    for (const match of matches) {
      const size = JSON.stringify(match).length + (bounded.length ? 1 : 0)
      if (total + size > 6_000) continue
      bounded.push(match)
      total += size
    }
    const now = new Date().toISOString()
    const insert = this.db.prepare(
      'insert into project_learning_usage(memory_id, retrieved_at) values (?, ?)'
    )
    const tx = this.db.transaction(() => {
      for (const item of bounded) insert.run(item.id, now)
    })
    tx()
    return bounded
  }

  private requireMemory(projectId: string, id: string, revision: number): ProjectMemory {
    const row = this.db
      .prepare('select value_json from project_memory where project_id = ? and id = ?')
      .get(projectId, id)
    const current = parseMemory(row)[0]
    if (!current) throw new Error('Project memory no longer exists.')
    if (current.revision !== revision)
      throw new Error('Project memory changed in another view. Refresh and try again.')
    return current
  }

  private findByHash(projectId: string, contentHash: string): ProjectMemory | null {
    const row = this.db
      .prepare('select value_json from project_memory where project_id = ? and content_hash = ?')
      .get(projectId, contentHash)
    return parseMemory(row)[0] ?? null
  }

  private writeMemory(memory: ProjectMemory): void {
    const tx = this.db.transaction(() => {
      this.db
        .prepare(
          `insert into project_memory(id, project_id, status, content_hash, value_json, updated_at) values (@id, @projectId, @status, @contentHash, @valueJson, @updatedAt) on conflict(id) do update set status=excluded.status, content_hash=excluded.content_hash, value_json=excluded.value_json, updated_at=excluded.updated_at`
        )
        .run({ ...memory, valueJson: JSON.stringify(memory) })
      this.db
        .prepare(
          'insert or replace into project_memory_revisions(memory_id, revision, value_json, created_at) values (?, ?, ?, ?)'
        )
        .run(memory.id, memory.revision, JSON.stringify(memory), memory.updatedAt)
      if (this.ftsAvailable) {
        this.db.prepare('delete from project_memory_fts where memory_id = ?').run(memory.id)
        if (memory.status === 'approved')
          this.db
            .prepare('insert into project_memory_fts(memory_id, project_id, text) values (?, ?, ?)')
            .run(
              memory.id,
              memory.projectId,
              `${memory.title} ${memory.tags.join(' ')} ${memory.body}`
            )
      }
    })
    tx()
  }
}

function parseMemory(row: unknown): ProjectMemory[] {
  if (!isJsonRow(row)) return []
  try {
    const parsed = projectMemorySchema.safeParse(JSON.parse(row.value_json))
    return parsed.success ? [parsed.data] : []
  } catch {
    return []
  }
}
function parseSkill(row: unknown): ProjectSkillProposal[] {
  if (!isJsonRow(row)) return []
  try {
    const parsed = projectSkillProposalSchema.safeParse(JSON.parse(row.value_json))
    return parsed.success ? [parsed.data] : []
  } catch {
    return []
  }
}
function isJsonRow(value: unknown): value is JsonRow {
  return (
    typeof value === 'object' &&
    value !== null &&
    'value_json' in value &&
    typeof (value as JsonRow).value_json === 'string'
  )
}
function isMemoryIdRow(value: unknown): value is { memory_id: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'memory_id' in value &&
    typeof (value as { memory_id?: unknown }).memory_id === 'string'
  )
}
function memoryHash(value: Pick<ProjectMemory, 'kind' | 'title' | 'body' | 'tags'>): string {
  return createHash('sha256')
    .update(
      [
        value.kind,
        value.title.trim().toLowerCase(),
        value.body.trim().toLowerCase(),
        [...value.tags]
          .map((tag) => tag.trim().toLowerCase())
          .sort()
          .join('|'),
      ].join('\n')
    )
    .digest('hex')
}
function score(item: ProjectMemory, words: string[]): number {
  const text = `${item.title} ${item.tags.join(' ')} ${item.body}`.toLowerCase()
  return words.reduce(
    (total, word) =>
      total + (text.includes(word) ? (item.title.toLowerCase().includes(word) ? 3 : 1) : 0),
    0
  )
}
