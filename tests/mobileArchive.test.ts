import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { listArchivedMobileThreads } from '../electron/mobile/archive'

const temporaryDirectories: string[] = []

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

describe('mobile archived thread projection', () => {
  it('reads opaque-safe metadata from archived Pi JSONL', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mobile-archive-'))
    temporaryDirectories.push(root)
    const sessionDirectory = path.join(root, 'sessions', 'workspace')
    fs.mkdirSync(sessionDirectory, { recursive: true })
    fs.writeFileSync(
      path.join(sessionDirectory, 'thread.jsonl.archived'),
      [
        JSON.stringify({ type: 'session', id: 'session-opaque', cwd: path.join(root, 'project') }),
        JSON.stringify({
          type: 'message',
          message: { role: 'user', content: [{ type: 'text', text: 'Review the archived chat' }] },
        }),
      ].join('\n')
    )

    const [thread] = listArchivedMobileThreads(root)
    expect(thread).toMatchObject({
      sessionId: 'session-opaque',
      workspacePath: path.join(root, 'project'),
      title: 'Review the archived chat',
    })
    expect(thread?.sessionPath.endsWith('.jsonl.archived')).toBe(true)
  })
})
