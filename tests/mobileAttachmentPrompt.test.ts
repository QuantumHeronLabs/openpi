import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { resolveMobileAttachments } from '../electron/mobile/attachmentPrompt'
import { MobileAttachmentStore } from '../electron/mobile/attachments'

const stores: MobileAttachmentStore[] = []

afterEach(() => {
  for (const store of stores.splice(0)) store.close()
})

function store(): MobileAttachmentStore {
  const value = new MobileAttachmentStore(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mobile-')))
  stores.push(value)
  return value
}

function ready(
  value: MobileAttachmentStore,
  deviceId: string,
  name: string,
  mime: 'image/png' | 'text/plain',
  data: Buffer
): string {
  const upload = value.begin(deviceId, {
    name,
    mime,
    size: data.length,
    sha256: createHash('sha256').update(data).digest('hex'),
  })
  value.chunk(deviceId, upload.attachmentId, 0, data.toString('base64'))
  value.commit(deviceId, upload.attachmentId)
  return upload.attachmentId
}

describe('mobile attachment prompt boundary', () => {
  it('keeps images native and text attachments explicitly delimited', () => {
    const value = store()
    const textId = ready(value, 'device-a', 'notes<&.md', 'text/plain', Buffer.from('hello'))
    const imageId = ready(
      value,
      'device-a',
      'pixel.png',
      'image/png',
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
    )
    const resolved = resolveMobileAttachments(value, 'device-a', [textId, imageId])
    expect(resolved.images).toHaveLength(1)
    expect(resolved.images[0]).toMatchObject({ type: 'image', mimeType: 'image/png' })
    expect(resolved.images[0]?.data).toBe(
      Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString('base64')
    )
    expect(resolved.text).toContain('name="notes&lt;&amp;.md"')
    expect(resolved.text).toContain('\nhello\n')
    expect(resolved.text).not.toContain('C:\\')
  })

  it('requires device ownership and rejects duplicate IDs', () => {
    const value = store()
    const id = ready(value, 'device-a', 'notes.txt', 'text/plain', Buffer.from('safe'))
    expect(() => resolveMobileAttachments(value, 'device-b', [id])).toThrow('unavailable')
    expect(() => resolveMobileAttachments(value, 'device-a', [id, id])).toThrow('unique')
  })
})
