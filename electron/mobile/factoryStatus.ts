import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'
import {
  MOBILE_FACTORY_LIMIT,
  type MobileFactoryGroup,
  type MobileFactoryPage,
  mobileFactoryPageSchema,
} from '../../src/lib/mobile/v2'
import { deterministicGatewayError } from './gatewayError'
import { type MobileOperationalAccessDeps, prepareOperationalProject } from './operationalAccess'
import type { MobileDevice } from './store'
import { openVerifiedWorkspaceFile, resolveWorkspaceResource } from './workspaceIdentity'

const MAX_RECORD_BYTES = 32 * 1024
const MAX_RECORD_SCAN = 250
const FACTORY_STATES = [
  'creating',
  'ready',
  'executing',
  'observing',
  'completed',
  'harvested',
  'failed',
  'stopped-key-revoked',
] as const

const recordSchema = z.object({
  run_id: z.string().min(1).max(160),
  roster: z.string().min(1).max(128),
  state: z.enum(FACTORY_STATES),
  limit_usd: z.number().min(0.01).max(5),
  spend_usd: z.number().nonnegative().nullable().optional(),
  source_dirty: z.array(z.unknown()).max(100_000).optional(),
  error: z.string().nullable().optional(),
  created_at: z.string().datetime(),
  updated_at: z.string().datetime(),
})

function opaqueUuid(seed: string): string {
  const hex = createHash('sha256').update(seed, 'utf8').digest('hex').slice(0, 32).split('')
  hex[12] = '4'
  const variant = Number.parseInt(hex[16] ?? '0', 16)
  hex[16] = ((variant & 0x3) | 0x8).toString(16)
  const value = hex.join('')
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`
}

export class MobileFactoryStatus {
  constructor(private readonly deps: MobileOperationalAccessDeps) {}

  async list(device: MobileDevice): Promise<MobileFactoryPage> {
    const current = this.deps.getDevice(device.deviceId)
    if (!current || current.revoked || !current.scopes.includes('operations:read'))
      throw deterministicGatewayError('scope_denied', 'Operational access is not granted.')
    const groups: MobileFactoryGroup[] = []
    for (const project of this.deps.getProjects()) {
      if (groups.length >= MOBILE_FACTORY_LIMIT) break
      try {
        const prepared = await prepareOperationalProject(this.deps, device, project.projectId)
        const runsPath = path.join(prepared.root.canonicalPath, '.factory', 'runs')
        const runs = await resolveWorkspaceResource(prepared.root, runsPath, 'directory')
        const entries = (await fs.readdir(runs.targetPath, { withFileTypes: true }))
          .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
          .slice(0, MAX_RECORD_SCAN)
        for (const entry of entries) {
          if (groups.length >= MOBILE_FACTORY_LIMIT) break
          const group = await this.readGroup(
            prepared.root,
            path.join(runs.targetPath, entry.name),
            project.projectId
          )
          if (group) groups.push(group)
        }
      } catch {}
    }
    groups.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    return mobileFactoryPageSchema.parse({ items: groups.slice(0, MOBILE_FACTORY_LIMIT) })
  }

  private async readGroup(
    root: Awaited<ReturnType<typeof prepareOperationalProject>>['root'],
    target: string,
    projectId: string
  ): Promise<MobileFactoryGroup | null> {
    try {
      const resource = await resolveWorkspaceResource(root, target, 'file')
      if (resource.size > MAX_RECORD_BYTES) return null
      const handle = await openVerifiedWorkspaceFile(root, resource)
      try {
        const bytes = await handle.readFile()
        if (bytes.length > MAX_RECORD_BYTES) return null
        const parsed = recordSchema.safeParse(JSON.parse(bytes.toString('utf8')))
        if (!parsed.success) return null
        const run = parsed.data
        const candidateId = opaqueUuid(`${projectId}\n${run.run_id}`)
        const elapsedMs = Math.max(0, Date.parse(run.updated_at) - Date.parse(run.created_at))
        const candidate = {
          candidateId,
          roster: run.roster,
          state: run.state,
          capUsd: run.limit_usd,
          spendUsd: run.spend_usd ?? 0,
          dirtyChangeCount: run.source_dirty?.length ?? 0,
          elapsedMs,
          ...(run.error ? { error: 'Factory run could not finish.' } : {}),
          reviewReady: run.state === 'completed' || run.state === 'harvested',
        }
        return {
          groupId: opaqueUuid(`group\n${projectId}\n${run.run_id}`),
          candidateCount: 1,
          totalCapUsd: run.limit_usd,
          updatedAt: run.updated_at,
          candidates: [candidate],
        }
      } finally {
        await handle.close()
      }
    } catch {
      return null
    }
  }
}
