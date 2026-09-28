import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import { type ImprovementDiscovery, improvementDiscoverySchema } from '../../src/lib/improvement'
import { parseStored, timestamp } from './improvementData'

const COALESCE_MS = 15 * 60_000
const TABLE_SQL = `
  create table if not exists improvement_discovery (
    id text primary key,
    project_id text not null,
    source text not null,
    status text not null,
    value_json text not null,
    updated_at text not null
  );
`

export class ImprovementDiscoveryStore {
  constructor(private readonly db: Database.Database) {
    const before = (
      this.db.prepare('pragma table_info(improvement_discovery)').all() as Array<{ name: string }>
    ).map((column) => column.name)
    if (before.includes('created_at') && !before.includes('status')) {
      this.db.transaction(() => {
        this.db.exec('alter table improvement_discovery rename to improvement_discovery_legacy')
        this.db.exec(TABLE_SQL)
        this.db.exec(`
          insert into improvement_discovery(id, project_id, source, status, value_json, updated_at)
          select id, project_id, source, 'queued',
            json_set(value_json, '$.status', 'queued', '$.eventCount', 1, '$.revision', 1,
              '$.updatedAt', json_extract(value_json, '$.createdAt')),
            created_at
          from improvement_discovery_legacy;
          drop table improvement_discovery_legacy;
        `)
      })()
    } else {
      this.db.exec(TABLE_SQL)
    }
    const columns = (
      this.db.prepare('pragma table_info(improvement_discovery)').all() as Array<{ name: string }>
    ).map((column) => column.name)
    if (!columns.includes('status'))
      this.db.exec(
        "alter table improvement_discovery add column status text not null default 'queued'"
      )
    if (!columns.includes('updated_at')) {
      this.db.exec(
        "alter table improvement_discovery add column updated_at text not null default ''"
      )
      if (columns.includes('created_at'))
        this.db.exec('update improvement_discovery set updated_at = created_at')
    }
    this.db.exec(`
      create index if not exists idx_improvement_discovery_queue
        on improvement_discovery(project_id, source, status, updated_at desc);
    `)
  }

  queue(input: {
    projectId: string
    projectPath: string
    source: ImprovementDiscovery['source']
    evidenceUris: string[]
  }): ImprovementDiscovery {
    const cutoff = new Date(Date.now() - COALESCE_MS).toISOString()
    const prior = parseStored(
      improvementDiscoverySchema,
      this.db
        .prepare(
          `select value_json from improvement_discovery
           where project_id = ? and source = ? and status = 'queued' and updated_at >= ?
           order by updated_at desc limit 1`
        )
        .get(input.projectId, input.source, cutoff)
    )
    const now = timestamp()
    const next = improvementDiscoverySchema.parse(
      prior
        ? {
            ...prior,
            evidenceUris: [...new Set([...prior.evidenceUris, ...input.evidenceUris])].slice(0, 20),
            eventCount: prior.eventCount + 1,
            revision: prior.revision + 1,
            updatedAt: now,
          }
        : {
            ...input,
            id: randomUUID(),
            status: 'queued',
            eventCount: 1,
            revision: 1,
            createdAt: now,
            updatedAt: now,
          }
    )
    this.write(next)
    return next
  }

  list(): ImprovementDiscovery[] {
    return (
      this.db
        .prepare('select value_json from improvement_discovery order by updated_at desc limit 100')
        .all() as unknown[]
    ).flatMap((row) => {
      const item = parseStored(improvementDiscoverySchema, row)
      return item ? [item] : []
    })
  }

  setStatus(
    id: string,
    expectedRevision: number,
    status: 'reviewed' | 'dismissed'
  ): ImprovementDiscovery {
    const current = parseStored(
      improvementDiscoverySchema,
      this.db.prepare('select value_json from improvement_discovery where id = ?').get(id)
    )
    if (!current) throw new Error('Discovery item no longer exists.')
    if (current.revision !== expectedRevision)
      throw new Error('Discovery item changed in another view. Refresh and try again.')
    const next = improvementDiscoverySchema.parse({
      ...current,
      status,
      revision: current.revision + 1,
      updatedAt: timestamp(),
    })
    this.write(next)
    return next
  }

  private write(item: ImprovementDiscovery): void {
    this.db
      .prepare(
        `insert into improvement_discovery(id, project_id, source, status, value_json, updated_at)
         values (?, ?, ?, ?, ?, ?)
         on conflict(id) do update set status=excluded.status,
           value_json=excluded.value_json, updated_at=excluded.updated_at`
      )
      .run(item.id, item.projectId, item.source, item.status, JSON.stringify(item), item.updatedAt)
  }
}
