import { describe, expect, it } from 'vitest'

import { appInfoSchema, sessionPromptSchema, threadSessionReadySchema } from '../src/lib/ipc'

describe('IPC schemas', () => {
  it('round-trips app info payloads', () => {
    const payload = { name: 'OpenPi', version: '0.2.0', releaseChannel: null }

    expect(appInfoSchema.parse(payload)).toEqual(payload)
  })

  it('rejects empty session prompts', () => {
    expect(() => sessionPromptSchema.parse({ text: '' })).toThrow()
  })

  it('preserves background session-ready authority while defaulting legacy events to foreground', () => {
    const ready = {
      cwd: 'C:/workspace',
      sessionFile: null,
      sessionId: null,
      sessionName: null,
      model: null,
      thinkingLevel: null,
    }

    expect(
      threadSessionReadySchema.parse({ threadId: 'mobile-thread', ready, foreground: false })
    ).toMatchObject({ foreground: false })
    expect(threadSessionReadySchema.parse({ threadId: 'legacy-thread', ready })).toMatchObject({
      foreground: true,
    })
  })
})
