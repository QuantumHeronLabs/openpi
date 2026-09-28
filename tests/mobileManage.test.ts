import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const { create, open } = vi.hoisted(() => ({ create: vi.fn(), open: vi.fn() }))

vi.mock('@earendil-works/pi-coding-agent', () => ({
  SessionManager: { create, open },
}))

import { createInactiveSession } from '../electron/mobile/manage'

const temporaryPaths: string[] = []

afterEach(() => {
  vi.clearAllMocks()
  for (const temporaryPath of temporaryPaths.splice(0)) {
    fs.rmSync(temporaryPath, { recursive: true, force: true })
  }
})

describe('createInactiveSession', () => {
  it('materializes an indexable Pi session before returning its path', () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mobile-manage-'))
    temporaryPaths.push(directory)
    const sessionPath = path.join(directory, 'new.jsonl')
    const appendSessionInfo = vi.fn()
    create.mockReturnValue({ getSessionFile: () => sessionPath })
    open.mockReturnValue({ appendSessionInfo })

    expect(createInactiveSession('C:\\workspace', 'Mobile chat')).toBe(sessionPath)
    expect(fs.existsSync(sessionPath)).toBe(true)
    expect(open).toHaveBeenCalledWith(sessionPath, undefined, 'C:\\workspace')
    expect(appendSessionInfo).toHaveBeenCalledWith('Mobile chat')
  })
})
