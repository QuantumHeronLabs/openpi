import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { IpcMain } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { registerSessionArchiveIpc } from '../electron/session/archiveIpc'
import type { ArchiveSessionsResult } from '../src/lib/ipc'
import { IPC } from '../src/lib/ipc'

type Handler = (event: unknown, payload: unknown) => Promise<unknown> | unknown
const temporaryRoots: string[] = []

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

function setup(
  activeFile: string | null = null,
  startSession = vi.fn(async () => undefined),
  isProtectedSession?: (sessionPath: string) => boolean
) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-archive-test-'))
  temporaryRoots.push(root)
  const sessionsDir = path.join(root, 'agent', 'sessions', 'project')
  fs.mkdirSync(sessionsDir, { recursive: true })
  const handlers = new Map<string, Handler>()
  let currentActiveFile = activeFile
  const refreshSessionIndex = vi.fn(async () => undefined)
  const ipcMain = {
    handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
  } as unknown as IpcMain
  registerSessionArchiveIpc({
    ipcMain,
    getAgentDir: () => path.join(root, 'agent'),
    getActiveSessionFile: () => currentActiveFile,
    getActiveCwd: () => root,
    getProjectPath: () => root,
    isProtectedSession,
    startSession,
    refreshSessionIndex,
    emitOutputLine: vi.fn(),
  })
  const archive = handlers.get(IPC.ARCHIVE_SESSIONS)
  const listArchived = handlers.get(IPC.LIST_ARCHIVED_SESSIONS)
  if (!archive) throw new Error('Archive handler was not registered')
  if (!listArchived) throw new Error('Archived list handler was not registered')
  return {
    sessionsDir,
    archive,
    listArchived,
    refreshSessionIndex,
    startSession,
    setActiveFile: (value: string | null) => {
      currentActiveFile = value
    },
  }
}

describe('session archive IPC', () => {
  it('archives valid files and reports invalid or missing paths per item', async () => {
    const { sessionsDir, archive, listArchived, refreshSessionIndex } = setup()
    const valid = path.join(sessionsDir, 'valid.jsonl')
    const missing = path.join(sessionsDir, 'missing.jsonl')
    fs.writeFileSync(valid, '{}\n')
    const result = (await archive(
      {},
      { paths: [valid, missing, path.join(os.tmpdir(), 'outside.jsonl')] }
    )) as ArchiveSessionsResult
    expect(result.archived).toBe(1)
    expect(result.skipped).toBe(2)
    expect(result.outcomes.map((outcome) => outcome.status)).toEqual([
      'archived',
      'skipped',
      'skipped',
    ])
    expect(fs.existsSync(`${valid}.archived`)).toBe(true)
    expect(refreshSessionIndex).toHaveBeenCalledOnce()
    const archived = (await listArchived({}, undefined)) as Array<{ projectPath: string | null }>
    expect(archived[0]?.projectPath).not.toBeNull()
  })

  it('rejects traversal, directories, symlinks, and already archived files explicitly', async () => {
    const { sessionsDir, archive } = setup()
    const traversal = `${sessionsDir}${path.sep}..${path.sep}project${path.sep}traversal.jsonl`
    const directory = path.join(sessionsDir, 'directory.jsonl')
    const archived = path.join(sessionsDir, 'finished.jsonl.archived')
    const outsideDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-archive-outside-'))
    temporaryRoots.push(outsideDirectory)
    const linked = path.join(sessionsDir, 'linked.jsonl')
    fs.writeFileSync(path.resolve(traversal), '{}\n')
    fs.mkdirSync(directory)
    fs.writeFileSync(archived, '{}\n')
    fs.symlinkSync(outsideDirectory, linked, process.platform === 'win32' ? 'junction' : 'dir')

    const result = (await archive(
      {},
      { paths: [traversal, directory, linked, archived] }
    )) as ArchiveSessionsResult
    expect(result.outcomes.map((outcome) => outcome.reason)).toEqual([
      'path_traversal',
      'not_a_file',
      'symlink_escape',
      'already_archived',
    ])
  })

  it('leaves the active session untouched when replacement fails', async () => {
    const failure = vi.fn(async () => {
      throw new Error('worker unavailable')
    })
    const setupResult = setup(null, failure)
    const actualActive = path.join(setupResult.sessionsDir, 'active.jsonl')
    fs.writeFileSync(actualActive, '{}\n')
    setupResult.setActiveFile(actualActive)
    const result = (await setupResult.archive(
      {},
      { paths: [actualActive] }
    )) as ArchiveSessionsResult
    expect(result.skipped).toBe(1)
    expect(result.outcomes[0]?.reason).toBe('active_replacement_failed')
    expect(fs.existsSync(actualActive)).toBe(true)
  })

  it('archives the active session only after its replacement starts', async () => {
    const setupResult = setup()
    const actualActive = path.join(setupResult.sessionsDir, 'active.jsonl')
    fs.writeFileSync(actualActive, '{}\n')
    setupResult.setActiveFile(actualActive)
    const result = (await setupResult.archive(
      {},
      { paths: [actualActive] }
    )) as ArchiveSessionsResult
    expect(setupResult.startSession).toHaveBeenCalledOnce()
    expect(result.archived).toBe(1)
    expect(result.outcomes[0]).toMatchObject({
      status: 'archived',
      projectPath: expect.any(String),
    })
    expect(fs.existsSync(`${actualActive}.archived`)).toBe(true)
  })

  it('keeps the self-improvement control session permanently available', async () => {
    const setupResult = setup(
      null,
      vi.fn(async () => undefined),
      (sessionPath) => sessionPath.endsWith('control.jsonl')
    )
    const control = path.join(setupResult.sessionsDir, 'control.jsonl')
    fs.writeFileSync(control, '{}\n')
    setupResult.setActiveFile(control)

    const result = (await setupResult.archive({}, { paths: [control] })) as ArchiveSessionsResult

    expect(result.outcomes[0]?.reason).toBe('special_session')
    expect(setupResult.startSession).not.toHaveBeenCalled()
    expect(fs.existsSync(control)).toBe(true)
  })
})
