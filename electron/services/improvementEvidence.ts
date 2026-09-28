import { randomUUID } from 'node:crypto'
import type Database from 'better-sqlite3'
import { type ImprovementEvidence, improvementEvidenceSchema } from '../../src/lib/improvement'
import { hashContent, parseStored, timestamp } from './improvementData'

export class ImprovementEvidenceStore {
  constructor(
    private readonly db: Database.Database,
    private readonly ftsAvailable: boolean
  ) {}

  record(
    input: Omit<ImprovementEvidence, 'id' | 'contentHash' | 'createdAt'>
  ): ImprovementEvidence {
    const existing = parseStored(
      improvementEvidenceSchema,
      this.db.prepare('select value_json from improvement_evidence where uri = ?').get(input.uri)
    )
    if (existing) return existing
    const evidence = improvementEvidenceSchema.parse({
      ...input,
      id: randomUUID(),
      contentHash: hashContent(`${input.uri}\n${input.excerpt}`),
      createdAt: timestamp(),
    })
    this.db
      .prepare(
        'insert into improvement_evidence(id, uri, project_id, content_hash, value_json, created_at) values (?, ?, ?, ?, ?, ?)'
      )
      .run(
        evidence.id,
        evidence.uri,
        evidence.projectId,
        evidence.contentHash,
        JSON.stringify(evidence),
        evidence.createdAt
      )
    if (this.ftsAvailable)
      this.db
        .prepare(
          'insert into improvement_evidence_fts(evidence_id, project_id, text) values (?, ?, ?)'
        )
        .run(evidence.id, evidence.projectId, `${evidence.title} ${evidence.excerpt}`)
    return evidence
  }

  find(uri: string): ImprovementEvidence | null {
    return parseStored(
      improvementEvidenceSchema,
      this.db.prepare('select value_json from improvement_evidence where uri = ?').get(uri)
    )
  }

  findMany(uris: readonly string[]): ImprovementEvidence[] {
    return uris.flatMap((uri) => {
      const evidence = this.find(uri)
      return evidence ? [evidence] : []
    })
  }

  search(query: string, projectId?: string): ImprovementEvidence[] {
    const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
    if (this.ftsAvailable) {
      try {
        const match = terms.map((term) => `"${term.replaceAll('"', '""')}"`).join(' AND ')
        const rows = this.db
          .prepare(
            `select e.value_json from improvement_evidence_fts f join improvement_evidence e on e.id = f.evidence_id
             where improvement_evidence_fts match ? and (? is null or e.project_id = ?)
             order by bm25(improvement_evidence_fts), e.created_at desc limit 20`
          )
          .all(match, projectId ?? null, projectId ?? null) as unknown[]
        return rows.flatMap((row) => {
          const evidence = parseStored(improvementEvidenceSchema, row)
          return evidence ? [evidence] : []
        })
      } catch {
        // FTS is an optimization. Keep retrieval deterministic when unavailable.
      }
    }
    return this.fallback(terms, projectId)
  }

  private fallback(terms: string[], projectId?: string): ImprovementEvidence[] {
    const all = (
      this.db
        .prepare('select value_json from improvement_evidence order by created_at desc')
        .all() as unknown[]
    ).flatMap((row) => {
      const evidence = parseStored(improvementEvidenceSchema, row)
      return evidence ? [evidence] : []
    })
    return all
      .filter((item) => !projectId || item.projectId === projectId)
      .map((item) => ({
        item,
        score: terms.reduce(
          (total, word) =>
            total +
            (item.title.toLowerCase().includes(word)
              ? 3
              : item.excerpt.toLowerCase().includes(word)
                ? 1
                : 0),
          0
        ),
      }))
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score || b.item.createdAt.localeCompare(a.item.createdAt))
      .slice(0, 20)
      .map((item) => item.item)
  }
}
