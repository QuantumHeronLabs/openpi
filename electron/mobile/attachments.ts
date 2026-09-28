import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { type MobileV2AttachmentInfo, mobileV2AttachmentInfoSchema } from '../../src/lib/mobile/v2'

export const MOBILE_ATTACHMENT_CHUNK_BYTES = 24 * 1024
export const MOBILE_ATTACHMENT_MAX_FILES = 4
export const MOBILE_ATTACHMENT_MAX_TOTAL_BYTES = 12 * 1024 * 1024
const MOBILE_ATTACHMENT_TTL_MS = 10 * 60_000
const MAX_IMAGE_BYTES = 5 * 1024 * 1024
const MAX_TEXT_BYTES = 256 * 1024

interface Upload {
  info: MobileV2AttachmentInfo
  deviceId: string
  expiresAt: number
  nextSequence: number
  receivedBytes: number
  chunks: Map<number, string>
}

interface ReadyAttachment {
  deviceId: string
  info: MobileV2AttachmentInfo
  expiresAt: number
}

export interface AttachmentChunkResult {
  attachmentId: string
  receivedBytes: number
  nextSequence: number
}

export class MobileAttachmentStore {
  private readonly uploads = new Map<string, Upload>()
  private readonly ready = new Map<string, ReadyAttachment>()

  constructor(private readonly root: string) {
    fs.rmSync(root, { recursive: true, force: true })
    fs.mkdirSync(root, { recursive: true })
  }

  begin(
    deviceId: string,
    input: Pick<MobileV2AttachmentInfo, 'name' | 'mime' | 'size' | 'sha256'>
  ): MobileV2AttachmentInfo {
    this.cleanup()
    const active = [
      ...[...this.uploads.values()].filter((upload) => upload.deviceId === deviceId),
      ...[...this.ready.values()].filter((attachment) => attachment.deviceId === deviceId),
    ]
    if (active.length >= MOBILE_ATTACHMENT_MAX_FILES) throw new Error('attachment limit reached')
    const total =
      [...this.uploads.values()]
        .filter((upload) => upload.deviceId === deviceId)
        .reduce((sum, upload) => sum + upload.receivedBytes, 0) +
      [...this.ready.values()]
        .filter((attachment) => attachment.deviceId === deviceId)
        .reduce((sum, attachment) => sum + attachment.info.size, 0)
    const maxBytes = input.mime.startsWith('image/') ? MAX_IMAGE_BYTES : MAX_TEXT_BYTES
    if (input.size > maxBytes) throw new Error('attachment is too large')
    if (total + input.size > MOBILE_ATTACHMENT_MAX_TOTAL_BYTES)
      throw new Error('attachment total limit reached')
    const info = mobileV2AttachmentInfoSchema.parse({
      attachmentId: randomUUID(),
      name: safeName(input.name),
      mime: input.mime,
      size: input.size,
      sha256: input.sha256,
    })
    this.uploads.set(info.attachmentId, {
      info,
      deviceId,
      expiresAt: Date.now() + MOBILE_ATTACHMENT_TTL_MS,
      nextSequence: 0,
      receivedBytes: 0,
      chunks: new Map(),
    })
    return info
  }

  chunk(
    deviceId: string,
    attachmentId: string,
    sequence: number,
    data: string
  ): AttachmentChunkResult {
    const upload = this.ownedUpload(deviceId, attachmentId)
    const bytes = Buffer.from(data, 'base64')
    if (bytes.length === 0 || bytes.length > MOBILE_ATTACHMENT_CHUNK_BYTES)
      throw new Error('attachment chunk size is invalid')
    const existing = upload.chunks.get(sequence)
    if (existing) {
      if (existing !== data) throw new Error('attachment chunk was replayed with different data')
      return this.chunkResult(upload)
    }
    if (sequence !== upload.nextSequence)
      throw new Error(`attachment sequence must be ${upload.nextSequence}`)
    if (upload.receivedBytes + bytes.length > upload.info.size)
      throw new Error('attachment exceeds declared size')
    fs.writeFileSync(this.partPath(attachmentId, sequence), bytes, { flag: 'wx' })
    upload.chunks.set(sequence, data)
    upload.nextSequence += 1
    upload.receivedBytes += bytes.length
    return this.chunkResult(upload)
  }

  commit(deviceId: string, attachmentId: string): MobileV2AttachmentInfo {
    const upload = this.ownedUpload(deviceId, attachmentId)
    if (upload.receivedBytes !== upload.info.size) throw new Error('attachment is incomplete')
    const bytes = Buffer.concat(
      [...upload.chunks.keys()]
        .sort((a, b) => a - b)
        .map((sequence) => {
          return fs.readFileSync(this.partPath(attachmentId, sequence))
        })
    )
    const digest = createHash('sha256').update(bytes).digest('hex')
    if (digest !== upload.info.sha256) throw new Error('attachment hash mismatch')
    validateMagic(upload.info.mime, bytes)
    fs.writeFileSync(this.readyPath(attachmentId), bytes, { flag: 'wx' })
    this.removeParts(upload)
    this.uploads.delete(attachmentId)
    this.ready.set(attachmentId, {
      deviceId,
      info: upload.info,
      expiresAt: Date.now() + MOBILE_ATTACHMENT_TTL_MS,
    })
    return upload.info
  }

  cancel(deviceId: string, attachmentId: string): void {
    const upload = this.uploads.get(attachmentId)
    if (upload) {
      if (upload.deviceId !== deviceId) throw new Error('attachment unavailable')
      this.removeParts(upload)
      this.uploads.delete(attachmentId)
      return
    }
    const ready = this.ready.get(attachmentId)
    if (!ready || ready.deviceId !== deviceId) throw new Error('attachment unavailable')
    this.removeReady(attachmentId)
    this.ready.delete(attachmentId)
  }

  getReady(deviceId: string, attachmentId: string): { info: MobileV2AttachmentInfo; data: Buffer } {
    this.cleanup()
    const ready = this.ready.get(attachmentId)
    if (!ready || ready.deviceId !== deviceId) throw new Error('attachment unavailable')
    return { info: ready.info, data: fs.readFileSync(this.readyPath(attachmentId)) }
  }

  cancelDevice(deviceId: string): void {
    for (const upload of [...this.uploads.values()]) {
      if (upload.deviceId !== deviceId) continue
      this.removeParts(upload)
      this.removeReady(upload.info.attachmentId)
      this.uploads.delete(upload.info.attachmentId)
    }
    for (const ready of [...this.ready.values()]) {
      if (ready.deviceId !== deviceId) continue
      this.removeReady(ready.info.attachmentId)
      this.ready.delete(ready.info.attachmentId)
    }
  }

  cleanup(now = Date.now()): void {
    for (const upload of [...this.uploads.values()]) {
      if (upload.expiresAt > now) continue
      this.removeParts(upload)
      this.removeReady(upload.info.attachmentId)
      this.uploads.delete(upload.info.attachmentId)
    }
    for (const ready of [...this.ready.values()]) {
      if (ready.expiresAt > now) continue
      this.removeReady(ready.info.attachmentId)
      this.ready.delete(ready.info.attachmentId)
    }
  }

  close(): void {
    this.uploads.clear()
    this.ready.clear()
    fs.rmSync(this.root, { recursive: true, force: true })
  }

  private ownedUpload(deviceId: string, attachmentId: string): Upload {
    this.cleanup()
    const upload = this.uploads.get(attachmentId)
    if (!upload || upload.deviceId !== deviceId) throw new Error('attachment unavailable')
    return upload
  }

  private chunkResult(upload: Upload): AttachmentChunkResult {
    return {
      attachmentId: upload.info.attachmentId,
      receivedBytes: upload.receivedBytes,
      nextSequence: upload.nextSequence,
    }
  }

  private partPath(attachmentId: string, sequence: number): string {
    return path.join(this.root, `${attachmentId}.${sequence}.part`)
  }

  private readyPath(attachmentId: string): string {
    return path.join(this.root, `${attachmentId}.ready`)
  }

  private removeParts(upload: Upload): void {
    for (const sequence of upload.chunks.keys())
      fs.rmSync(this.partPath(upload.info.attachmentId, sequence), { force: true })
  }

  private removeReady(attachmentId: string): void {
    fs.rmSync(this.readyPath(attachmentId), { force: true })
  }
}

function safeName(value: string): string {
  const name = value
    .replace(/[\\/]/gu, '_')
    .trim()
    .split('')
    .filter((char) => {
      const code = char.codePointAt(0) ?? 0
      return code > 0x1f && code !== 0x7f
    })
    .join('')
    .slice(0, 128)
  return name || 'attachment'
}

function validateMagic(mime: MobileV2AttachmentInfo['mime'], bytes: Buffer): void {
  const valid =
    (mime === 'image/png' &&
      bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) ||
    (mime === 'image/jpeg' && bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) ||
    (mime === 'image/webp' &&
      bytes.subarray(0, 4).toString() === 'RIFF' &&
      bytes.subarray(8, 12).toString() === 'WEBP') ||
    (!mime.startsWith('image/') && isUtf8(bytes))
  if (!valid) throw new Error('attachment MIME does not match its content')
}

function isUtf8(bytes: Buffer): boolean {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return !text.includes('\u0000')
  } catch {
    return false
  }
}
