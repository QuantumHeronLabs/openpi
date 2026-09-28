import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import { type ResearchSnapshot, researchSnapshotSchema } from '../../src/lib/improvement'
import { hashContent, parseStored, timestamp } from './improvementData'

export class ImprovementResearchStore {
  constructor(private readonly db: Database.Database) {
    this.db.exec(`
      create table if not exists improvement_research (
        id text primary key,
        project_id text not null,
        content_hash text not null,
        value_json text not null,
        retrieved_at text not null,
        unique(project_id, content_hash)
      );
      create index if not exists idx_improvement_research_project
        on improvement_research(project_id, retrieved_at desc);
    `)
  }

  record(input: {
    projectId: string
    projectPath: string
    url: string
    title: string
    excerpt: string
  }): ResearchSnapshot {
    const contentHash = hashContent(`${input.url}\n${input.title}\n${input.excerpt}`)
    const existing = parseStored(
      researchSnapshotSchema,
      this.db
        .prepare(
          'select value_json from improvement_research where project_id = ? and content_hash = ?'
        )
        .get(input.projectId, contentHash)
    )
    if (existing) return existing
    const id = randomUUID()
    const snapshot = researchSnapshotSchema.parse({
      ...input,
      id,
      contentHash,
      evidenceUri: `evidence://research/${id}/snapshot/${contentHash}`,
      retrievedAt: timestamp(),
    })
    this.db
      .prepare(
        `insert into improvement_research
          (id, project_id, content_hash, value_json, retrieved_at)
         values (?, ?, ?, ?, ?)`
      )
      .run(
        snapshot.id,
        snapshot.projectId,
        snapshot.contentHash,
        JSON.stringify(snapshot),
        snapshot.retrievedAt
      )
    return snapshot
  }

  list(): ResearchSnapshot[] {
    return (
      this.db
        .prepare('select value_json from improvement_research order by retrieved_at desc limit 100')
        .all() as unknown[]
    ).flatMap((row) => {
      const item = parseStored(researchSnapshotSchema, row)
      return item ? [item] : []
    })
  }
}
