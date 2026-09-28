import type { ImageContent } from '@earendil-works/pi-ai'
import type { MobileAttachmentStore } from './attachments'

export interface ResolvedMobileAttachments {
  images: ImageContent[]
  text: string
}

/**
 * Resolves opaque, device-owned upload IDs immediately before a Pi turn.
 * The gateway never receives the returned bytes; they stay inside main and
 * are passed only to the existing sidecar prompt API.
 */
export function resolveMobileAttachments(
  store: MobileAttachmentStore | null,
  deviceId: string,
  attachmentIds: readonly string[] | undefined
): ResolvedMobileAttachments {
  if (!attachmentIds || attachmentIds.length === 0) return { images: [], text: '' }
  if (!store) throw new Error('attachments unavailable')
  const unique = [...new Set(attachmentIds)]
  if (unique.length !== attachmentIds.length) throw new Error('attachment IDs must be unique')
  if (unique.length > 4) throw new Error('attachment limit reached')

  const images: ImageContent[] = []
  const textParts: string[] = []
  for (const attachmentId of unique) {
    const { info, data } = store.getReady(deviceId, attachmentId)
    if (info.mime.startsWith('image/')) {
      images.push({ type: 'image', data: data.toString('base64'), mimeType: info.mime })
    } else {
      textParts.push(
        `<openpi-attachment name="${escapeAttribute(info.name)}" mime="${info.mime}">\n${data.toString('utf8')}\n</openpi-attachment>`
      )
    }
  }
  return { images, text: textParts.join('\n\n') }
}

function escapeAttribute(value: string): string {
  return value.replace(/[&<>"']/gu, (character) => {
    switch (character) {
      case '&':
        return '&amp;'
      case '<':
        return '&lt;'
      case '>':
        return '&gt;'
      case '"':
        return '&quot;'
      case "'":
        return '&apos;'
      default:
        return character
    }
  })
}
