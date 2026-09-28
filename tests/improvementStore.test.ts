import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it } from 'vitest'
import { ImprovementStore } from '../electron/services/improvementStore'

const directories: string[] = []
const stores: ImprovementStore[] = []

function setup(): ImprovementStore {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-improvement-test-'))
  directories.push(directory)
  const store = new ImprovementStore(path.join(directory, 'openpi-improvement.sqlite'))
  stores.push(store)
  return store
}

afterEach(() => {
  for (const store of stores.splice(0)) store.close()
  for (const directory of directories.splice(0))
    fs.rmSync(directory, { recursive: true, force: true })
})

describe('ImprovementStore', () => {
  it('keeps immutable evidence and deduplicates equivalent findings', () => {
    const store = setup()
    const projectId = 'project_abc123'
    const evidence = store.recordEvidence({
      uri: 'evidence://session/session-a/entry/entry-a/snapshot/abc',
      projectId,
      kind: 'session',
      title: 'Failed archive action',
      excerpt: 'Archive dialog was not reachable after the backdrop appeared.',
    })
    const input = {
      projectId,
      projectPath: 'C:\\repo',
      title: 'Archive dialog accessibility',
      claim: 'The archive confirmation must remain keyboard accessible.',
      reproduction: 'Open archive and press Tab.',
      targetMetric: 'Dialog focus remains inside the modal.',
      risk: 'low' as const,
      confidence: 'high' as const,
      evidenceUris: [evidence.uri],
    }
    const first = store.createFinding(input)
    const duplicate = store.createFinding(input)
    expect(duplicate.id).toBe(first.id)
    expect(store.searchEvidence('archive dialog', projectId)).toHaveLength(1)
  })

  it('requires the expected revision when reviewing findings and keeps a history', () => {
    const store = setup()
    const evidence = store.recordEvidence({
      uri: 'evidence://research/test/snapshot/abc',
      projectId: 'project_abc123',
      kind: 'research',
      title: 'Harness research',
      excerpt: 'Use bounded evidence bundles and isolated workspaces.',
    })
    const finding = store.createFinding({
      projectId: 'project_abc123',
      projectPath: 'C:\\repo',
      title: 'Bound candidate workspaces',
      claim: 'Candidate edits must not share the running checkout.',
      reproduction: 'Start a candidate while the stable application is open.',
      targetMetric: 'Stable profile remains unchanged.',
      risk: 'high',
      confidence: 'high',
      evidenceUris: [evidence.uri],
    })
    expect(() => store.setFindingStatus(finding.id, 99, 'accepted')).toThrow(/changed/i)
    const accepted = store.setFindingStatus(finding.id, finding.revision, 'accepted')
    expect(accepted.status).toBe('accepted')
    expect(accepted.revision).toBe(2)
  })

  it('coalesces discovery events by project and source while preserving evidence', () => {
    const store = setup()
    const input = {
      projectId: 'project_abc123',
      projectPath: 'C:\\repo',
      source: 'signal' as const,
      evidenceUris: ['evidence://signal/one/entry'],
    }
    const first = store.discovery.queue(input)
    const second = store.discovery.queue({
      ...input,
      evidenceUris: ['evidence://signal/two/entry'],
    })
    const separate = store.discovery.queue({ ...input, source: 'diagnostic' })

    expect(second.id).toBe(first.id)
    expect(second.eventCount).toBe(2)
    expect(second.revision).toBe(2)
    expect(second.evidenceUris).toEqual([
      'evidence://signal/one/entry',
      'evidence://signal/two/entry',
    ])
    expect(separate.id).not.toBe(first.id)
    expect(() => store.discovery.setStatus(first.id, 1, 'reviewed')).toThrow(/changed/i)
    expect(store.discovery.setStatus(first.id, second.revision, 'reviewed').status).toBe('reviewed')
  })

  it('migrates the prototype discovery table without losing queued evidence', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-improvement-migration-'))
    directories.push(directory)
    const dbPath = path.join(directory, 'openpi-improvement.sqlite')
    const createdAt = new Date().toISOString()
    const id = '11111111-1111-4111-8111-111111111111'
    const db = new Database(dbPath)
    db.exec(
      'create table improvement_discovery (id text primary key, project_id text not null, source text not null, value_json text not null, created_at text not null)'
    )
    db.prepare(
      'insert into improvement_discovery(id, project_id, source, value_json, created_at) values (?, ?, ?, ?, ?)'
    ).run(
      id,
      'project_abc123',
      'signal',
      JSON.stringify({
        id,
        projectId: 'project_abc123',
        projectPath: 'C:\\repo',
        source: 'signal',
        evidenceUris: ['evidence://signal/one/entry'],
        createdAt,
      }),
      createdAt
    )
    db.close()

    const store = new ImprovementStore(dbPath)
    stores.push(store)

    expect(store.discovery.list()).toMatchObject([
      { id, status: 'queued', eventCount: 1, revision: 1 },
    ])
    expect(
      store.discovery.queue({
        projectId: 'project_abc123',
        projectPath: 'C:\\repo',
        source: 'signal',
        evidenceUris: ['evidence://signal/two/entry'],
      }).eventCount
    ).toBe(2)
  })
})
