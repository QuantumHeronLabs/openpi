import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  MOBILE_ATTACHMENT_CHUNK_BYTES,
  MobileAttachmentStore,
} from '../electron/mobile/attachments'

const stores: MobileAttachmentStore[] = []

afterEach(() => {
  for (const store of stores.splice(0)) store.close()
})

function store(): MobileAttachmentStore {
  const value = new MobileAttachmentStore(fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mobile-')))
  stores.push(value)
  return value
}

function sha256(data: Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

function chunkData(data: Buffer): string[] {
  const chunks: string[] = []
  for (let offset = 0; offset < data.length; offset += MOBILE_ATTACHMENT_CHUNK_BYTES)
    chunks.push(data.subarray(offset, offset + MOBILE_ATTACHMENT_CHUNK_BYTES).toString('base64'))
  return chunks
}

describe('mobile attachment store', () => {
  it('accepts idempotent ordered chunks and returns opaque ready metadata', () => {
    const data = Buffer.from('# Notes\nkeep this bounded\n', 'utf8')
    const value = store()
    const upload = value.begin('device-a', {
      name: 'C:\\secret\\notes.md',
      mime: 'text/markdown',
      size: data.length,
      sha256: sha256(data),
    })
    expect(upload.name).not.toMatch(/[\\/]/u)
    const chunks = chunkData(data)
    chunks.forEach((chunk, sequence) => {
      value.chunk('device-a', upload.attachmentId, sequence, chunk)
    })
    expect(value.chunk('device-a', upload.attachmentId, 0, chunks[0] ?? '')).toMatchObject({
      receivedBytes: data.length,
      nextSequence: chunks.length,
    })
    expect(value.commit('device-a', upload.attachmentId)).toEqual(upload)
    expect(value.getReady('device-a', upload.attachmentId).data.equals(data)).toBe(true)
  })

  it('rejects replay with different data, out of order chunks, and cross-device reads', () => {
    const data = Buffer.from('safe text', 'utf8')
    const value = store()
    const upload = value.begin('device-a', {
      name: 'notes.txt',
      mime: 'text/plain',
      size: data.length,
      sha256: sha256(data),
    })
    expect(() =>
      value.chunk('device-a', upload.attachmentId, 1, Buffer.from('x').toString('base64'))
    ).toThrow('attachment sequence')
    const encoded = data.toString('base64')
    value.chunk('device-a', upload.attachmentId, 0, encoded)
    expect(() =>
      value.chunk('device-a', upload.attachmentId, 0, Buffer.from('different').toString('base64'))
    ).toThrow('replayed')
    expect(() => value.commit('device-b', upload.attachmentId)).toThrow('attachment unavailable')
  })

  it('enforces text/image bounds and validates hash and content signatures', () => {
    const value = store()
    expect(() =>
      value.begin('device-a', {
        name: 'large.txt',
        mime: 'text/plain',
        size: 256 * 1024 + 1,
        sha256: 'a'.repeat(64),
      })
    ).toThrow('too large')
    const image = Buffer.from('not a png')
    const upload = value.begin('device-a', {
      name: 'image.png',
      mime: 'image/png',
      size: image.length,
      sha256: sha256(image),
    })
    value.chunk('device-a', upload.attachmentId, 0, image.toString('base64'))
    expect(() => value.commit('device-a', upload.attachmentId)).toThrow('MIME')
  })

  it('cleans uploads and ready files when a device is revoked', () => {
    const value = store()
    const data = Buffer.from('remove me', 'utf8')
    const upload = value.begin('device-a', {
      name: 'remove.txt',
      mime: 'text/plain',
      size: data.length,
      sha256: sha256(data),
    })
    value.chunk('device-a', upload.attachmentId, 0, data.toString('base64'))
    value.commit('device-a', upload.attachmentId)
    expect(value.getReady('device-a', upload.attachmentId).data.equals(data)).toBe(true)
    value.cancelDevice('device-a')
    expect(() => value.getReady('device-a', upload.attachmentId)).toThrow('attachment unavailable')
  })
})
