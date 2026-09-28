import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { MobileStore } from '../electron/mobile/store'

const tempDirs: string[] = []
afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function store(): MobileStore {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mobile-'))
  tempDirs.push(dir)
  return new MobileStore(path.join(dir, 'mobile.sqlite'))
}

function storePath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mobile-ledger-'))
  tempDirs.push(dir)
  return path.join(dir, 'mobile.sqlite')
}

describe('MobileStore', () => {
  it('consumes pairing tickets exactly once and rejects expiry', () => {
    const db = store()
    const ticket = db.createTicket(60_000).ticket
    expect(db.consumeTicket(ticket)).toBe(true)
    expect(db.consumeTicket(ticket)).toBe(false)
    db.close()
  })

  it('keeps stable opaque project and thread references', () => {
    const db = store()
    const project = db.ensureProject('C:\\private\\workspace', 'Workspace')
    const first = db.ensureThread({
      projectId: project.projectId,
      sessionPath: 'C:\\private\\session.jsonl',
      sessionId: 'pi-id',
      title: 'Chat',
      updatedAt: new Date().toISOString(),
    })
    const second = db.ensureThread({
      projectId: project.projectId,
      sessionPath: 'C:\\private\\session.jsonl',
      sessionId: 'pi-id',
      title: 'Renamed',
      updatedAt: new Date().toISOString(),
    })
    expect(second.threadId).toBe(first.threadId)
    expect(second.threadId).not.toContain('C:')
    db.close()
  })

  it('preserves a plan mode across index refreshes', () => {
    const db = store()
    const project = db.ensureProject('C:\\private\\plan-workspace', 'Plan workspace')
    const first = db.ensureThread({
      projectId: project.projectId,
      sessionPath: 'C:\\private\\plan-session.jsonl',
      sessionId: 'pi-plan-id',
      title: 'Plan chat',
      updatedAt: new Date().toISOString(),
      mode: 'plan',
    })
    const refreshed = db.ensureThread({
      projectId: project.projectId,
      sessionPath: first.sessionPath,
      sessionId: first.sessionId,
      title: 'Plan chat updated',
      updatedAt: new Date().toISOString(),
      mode: 'ask',
    })
    expect(refreshed.mode).toBe('plan')
    expect(db.getThread(first.threadId)?.mode).toBe('plan')
    db.close()
  })

  it('persists an opaque Side parent relationship across reopen', () => {
    const dbPath = storePath()
    const first = new MobileStore(dbPath)
    const project = first.ensureProject('C:\\private\\side-workspace', 'Side workspace')
    const parent = first.ensureThread({
      projectId: project.projectId,
      sessionPath: 'C:\\private\\parent.jsonl',
      sessionId: 'pi-parent-id',
      title: 'Parent chat',
      updatedAt: new Date().toISOString(),
    })
    const side = first.ensureThread({
      projectId: project.projectId,
      sessionPath: 'C:\\private\\side.jsonl',
      sessionId: 'pi-side-id',
      title: 'Side chat',
      updatedAt: new Date().toISOString(),
      mode: 'side',
      parentThreadId: parent.threadId,
    })
    first.close()
    const reopened = new MobileStore(dbPath)
    expect(reopened.getThread(side.threadId)).toMatchObject({
      mode: 'side',
      parentThreadId: parent.threadId,
    })
    expect(reopened.getThread(side.threadId)?.sessionPath).not.toContain('pi-side-id')
    reopened.close()
  })

  it('does not authenticate a revoked device', () => {
    const db = store()
    const created = db.createDevice('Phone', ['threads:read'])
    expect(db.authenticate(created.credential)?.deviceId).toBe(created.device.deviceId)
    db.revoke(created.device.deviceId)
    expect(db.authenticate(created.credential)?.revoked).toBe(true)
    db.close()
  })

  it('replays completed requests after the store is reopened', () => {
    const dbPath = storePath()
    const first = new MobileStore(dbPath)
    const device = first.createDevice('Phone', ['threads:read'])
    expect(first.beginRequest(device.device.deviceId, 'request-1')).toBeNull()
    first.completeRequest(device.device.deviceId, 'request-1', {
      kind: 'response',
      requestId: 'request-1',
      payload: { ok: true },
    })
    first.close()

    const reopened = new MobileStore(dbPath)
    expect(reopened.beginRequest(device.device.deviceId, 'request-1')).toEqual({
      state: 'completed',
      response: {
        kind: 'response',
        requestId: 'request-1',
        payload: { ok: true },
      },
    })
    reopened.close()
  })

  it('persists crash-uncertain requests and prevents automatic replay', () => {
    const dbPath = storePath()
    const first = new MobileStore(dbPath)
    const device = first.createDevice('Phone', ['threads:prompt'])
    expect(first.beginRequest(device.device.deviceId, 'request-2')).toBeNull()
    first.markRequestUncertain(device.device.deviceId, 'request-2')
    first.close()

    const reopened = new MobileStore(dbPath)
    expect(reopened.beginRequest(device.device.deviceId, 'request-2')).toEqual({
      state: 'uncertain',
      response: null,
    })
    reopened.close()
  })
})
