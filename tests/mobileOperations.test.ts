import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { OperationalReadModel } from '../electron/mobile/operations'
import { MobileStore } from '../electron/mobile/store'

const dirs: string[] = []
const stores: MobileStore[] = []
afterEach(() => {
  for (const store of stores.splice(0)) store.close()
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function makeStore(): MobileStore {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-operations-'))
  dirs.push(dir)
  const store = new MobileStore(path.join(dir, 'mobile.sqlite'))
  stores.push(store)
  return store
}

const sqliteAvailable = (() => {
  try {
    const database = makeStore()
    database.close()
    return true
  } catch {
    return false
  }
})()

const projectId = '11111111-1111-4111-8111-111111111111'
const threadId = '22222222-2222-4222-8222-222222222222'

describe('operational projections', () => {
  it.skipIf(!sqliteAvailable)(
    'redacts workspace paths and emits bounded health and receipts',
    () => {
      const store = makeStore()
      const model = new OperationalReadModel()
      const projects = [
        {
          projectId,
          workspacePath: 'C:\\private\\secret',
          displayName: 'Workspace',
          available: true,
        },
      ]
      const threads = [
        {
          threadId,
          projectId,
          title: 'Review thread',
          updatedAt: new Date().toISOString(),
          archived: false,
          publicStatus: 'ready_to_review' as const,
          reviewSummary: { files: 2, addedLines: 4, removedLines: 1 },
        },
      ]
      model.refresh(projects, threads, [], store)
      const overview = model.read(projects, threads, [], store)
      const serialized = JSON.stringify(overview)
      expect(serialized).not.toContain('private')
      expect(overview.projects[0]?.state).toBe('needs_review')
      expect(overview.receipts[0]?.requiresReview).toBe(true)
      store.close()
    }
  )

  it.skipIf(!sqliteAvailable)(
    'does not promote missing review evidence into Ready for review',
    () => {
      const store = makeStore()
      const model = new OperationalReadModel()
      const projects = [
        { projectId, workspacePath: 'C:\\private\\secret', displayName: 'Workspace' },
      ]
      const threads = [
        {
          threadId,
          projectId,
          title: 'Idle thread',
          updatedAt: new Date().toISOString(),
          archived: false,
          publicStatus: 'ready_to_review' as const,
        },
      ]
      model.refresh(projects, threads, [], store)
      const overview = model.read(projects, threads, [], store)
      expect(overview.readyForReview).toHaveLength(0)
      expect(overview.projects[0]?.state).toBe('safe_to_continue')
      store.close()
    }
  )

  it.skipIf(!sqliteAvailable)('retains no more than 200 rows overall and 50 per project', () => {
    const store = makeStore()
    for (let index = 0; index < 210; index += 1) {
      store.saveOperationalReceipt({
        receiptId: index.toString(16).padStart(32, '0'),
        projectId:
          index < 60
            ? projectId
            : `00000000-0000-4000-8000-${index.toString(16).padStart(12, '0')}`,
        threadId: null,
        origin: 'desktop',
        kind: 'recovery',
        outcome: 'completed',
        summary: 'Completed.',
        changedFileCount: 0,
        reviewFileCount: 0,
        testStatus: 'unknown',
        elapsedMs: null,
        cost: null,
        requiresReview: false,
        recoverySummary: null,
        at: new Date(1_000 + index).toISOString(),
      })
    }
    const allReceipts = [
      ...store.listOperationalReceipts(undefined, undefined, 0, 50),
      ...store.listOperationalReceipts(undefined, undefined, 50, 50),
      ...store.listOperationalReceipts(undefined, undefined, 100, 50),
      ...store.listOperationalReceipts(undefined, undefined, 150, 50),
    ]
    expect(allReceipts).toHaveLength(200)
    expect(store.listOperationalReceipts(projectId, undefined, 0, 100)).toHaveLength(50)
    store.close()
  })
})
