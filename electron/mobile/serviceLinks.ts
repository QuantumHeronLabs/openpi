import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import {
  MOBILE_SERVICE_LIMIT,
  type MobileServiceLink,
  type MobileServicePage,
  mobileServicePageSchema,
} from '../../src/lib/mobile/v2'
import { type MobileOperationalAccessDeps, prepareOperationalProject } from './operationalAccess'
import type { MobileDevice } from './store'
import { openVerifiedWorkspaceFile, resolveWorkspaceResource } from './workspaceIdentity'
import { containsMobileSecret } from './workspaceSafety'

const MANIFEST_PATH = '.openpi/services.json'
const MAX_MANIFEST_BYTES = 16 * 1024
const EMPTY_REVISION = createHash('sha256').update('').digest('hex')

const manifestSchema = z
  .object({
    version: z.literal(1),
    services: z
      .array(
        z
          .object({
            name: z.string().min(1).max(80),
            url: z.string().url().max(2048),
            state: z.enum(['running', 'degraded', 'stopped', 'unknown']).default('unknown'),
            updatedAt: z.string().datetime().optional(),
          })
          .strict()
      )
      .max(MOBILE_SERVICE_LIMIT),
  })
  .strict()

function opaqueUuid(seed: string): string {
  const hex = createHash('sha256').update(seed, 'utf8').digest('hex').slice(0, 32).split('')
  hex[12] = '4'
  const variant = Number.parseInt(hex[16] ?? '0', 16)
  hex[16] = ((variant & 0x3) | 0x8).toString(16)
  const value = hex.join('')
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`
}

function isTailscaleIpv4(hostname: string): boolean {
  const parts = hostname.split('.').map(Number)
  return (
    parts.length === 4 &&
    parts.every((part) => Number.isInteger(part) && part >= 0 && part <= 255) &&
    parts[0] === 100 &&
    (parts[1] ?? 0) >= 64 &&
    (parts[1] ?? 0) <= 127
  )
}

export function verifiedMobileServiceUrl(raw: string): string | null {
  try {
    const value = new URL(raw)
    const hostname = value.hostname.toLowerCase().replace(/^\[|\]$/g, '')
    const tailscaleHost =
      hostname.endsWith('.ts.net') ||
      isTailscaleIpv4(hostname) ||
      hostname.startsWith('fd7a:115c:a1e0:')
    if (
      value.protocol !== 'https:' ||
      !tailscaleHost ||
      value.username ||
      value.password ||
      value.search ||
      value.hash
    )
      return null
    return value.toString()
  } catch {
    return null
  }
}

export class MobileServiceLinks {
  constructor(private readonly deps: MobileOperationalAccessDeps) {}

  async list(device: MobileDevice, projectId: string): Promise<MobileServicePage> {
    const prepared = await prepareOperationalProject(this.deps, device, projectId)
    const target = path.join(prepared.root.canonicalPath, ...MANIFEST_PATH.split('/'))
    try {
      const resource = await resolveWorkspaceResource(prepared.root, target, 'file')
      if (resource.size > MAX_MANIFEST_BYTES) return this.empty(projectId)
      const handle = await openVerifiedWorkspaceFile(prepared.root, resource)
      try {
        const bytes = await handle.readFile()
        if (bytes.length > MAX_MANIFEST_BYTES || containsMobileSecret(bytes))
          return this.empty(projectId)
        const manifest = manifestSchema.safeParse(JSON.parse(bytes.toString('utf8')))
        if (!manifest.success) return this.empty(projectId)
        const fallbackTime = (await fs.stat(resource.targetPath)).mtime.toISOString()
        const items: MobileServiceLink[] = []
        for (const service of manifest.data.services) {
          const url = verifiedMobileServiceUrl(service.url)
          if (!url) continue
          items.push({
            serviceId: opaqueUuid(`${projectId}\n${url}`),
            name: service.name,
            state: service.state,
            url,
            updatedAt: service.updatedAt ?? fallbackTime,
          })
        }
        return mobileServicePageSchema.parse({
          projectId,
          revision: createHash('sha256').update(bytes).digest('hex'),
          items,
        })
      } finally {
        await handle.close()
      }
    } catch {
      return this.empty(projectId)
    }
  }

  private empty(projectId: string): MobileServicePage {
    return { projectId, revision: EMPTY_REVISION, items: [] }
  }
}
