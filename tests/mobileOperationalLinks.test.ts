import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { MobileFactoryStatus } from '../electron/mobile/factoryStatus'
import { mobileServerFeatures } from '../electron/mobile/gateway'
import { requiredScope } from '../electron/mobile/gatewaySupport'
import { MobileServiceLinks, verifiedMobileServiceUrl } from '../electron/mobile/serviceLinks'
import type { MobileDevice, MobileProjectRef } from '../electron/mobile/store'

const roots: string[] = []
const device: MobileDevice = {
  deviceId: '22222222-2222-4222-8222-222222222222',
  displayName: 'test device',
  scopes: ['operations:read'],
  revoked: false,
  lastSeenAt: null,
}

async function fixture() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'openpi-operational-'))
  roots.push(root)
  const project: MobileProjectRef = {
    projectId: '11111111-1111-4111-8111-111111111111',
    displayName: 'fixture',
    workspacePath: root,
    executionKind: 'local',
    available: true,
  }
  const deps = {
    getProjects: () => [project],
    getDevice: (deviceId: string) => (deviceId === device.deviceId ? device : null),
    isWorkspaceTrusted: (workspacePath: string) => workspacePath === root,
  }
  return { root, project, deps }
}

afterEach(async () => {
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true })
})

describe('mobile operational links', () => {
  it('negotiates new server features only for clients that request them', () => {
    expect(mobileServerFeatures([])).toEqual(['editor_grants_v1', 'approval_v2'])
    expect(
      mobileServerFeatures(['git_commit_v1', 'git_push_v1', 'factory_read_v1', 'service_links_v1'])
    ).toEqual([
      'editor_grants_v1',
      'approval_v2',
      'git_commit_v1',
      'git_push_v1',
      'factory_read_v1',
      'service_links_v1',
    ])
    expect(requiredScope('factory.list')).toBe('operations:read')
    expect(requiredScope('services.list')).toBe('operations:read')
  })

  it('accepts only credential-free HTTPS links on the Tailscale network', () => {
    expect(verifiedMobileServiceUrl('https://preview.tailnet-name.ts.net/app')).toBe(
      'https://preview.tailnet-name.ts.net/app'
    )
    expect(verifiedMobileServiceUrl('https://100.100.10.20:8443/')).toBe(
      'https://100.100.10.20:8443/'
    )
    expect(verifiedMobileServiceUrl('http://preview.tailnet-name.ts.net/')).toBeNull()
    expect(verifiedMobileServiceUrl('https://localhost:4501/')).toBeNull()
    expect(verifiedMobileServiceUrl('https://preview.tailnet-name.ts.net/?token=secret')).toBeNull()
  })

  it('projects bounded service cards without exposing manifest-only fields', async () => {
    const { root, project, deps } = await fixture()
    await fs.mkdir(path.join(root, '.openpi'))
    await fs.writeFile(
      path.join(root, '.openpi', 'services.json'),
      JSON.stringify({
        version: 1,
        services: [
          {
            name: 'Preview',
            url: 'https://preview.tailnet-name.ts.net/app',
            state: 'running',
          },
          { name: 'Local only', url: 'http://127.0.0.1:4501/', state: 'running' },
        ],
      })
    )
    const page = await new MobileServiceLinks(deps).list(device, project.projectId)
    expect(page.items).toHaveLength(1)
    expect(page.items[0]).toMatchObject({ name: 'Preview', state: 'running' })
    expect(JSON.stringify(page)).not.toContain('127.0.0.1')
    expect(page.revision).toMatch(/^[a-f0-9]{64}$/)
  })

  it('projects Factory records as sanitized status-only candidates', async () => {
    const { root, deps } = await fixture()
    await fs.mkdir(path.join(root, '.factory', 'runs'), { recursive: true })
    await fs.writeFile(
      path.join(root, '.factory', 'runs', 'run.json'),
      JSON.stringify({
        run_id: 'private-run-name',
        roster: 'deepestseek',
        state: 'completed',
        limit_usd: 1,
        spend_usd: 0.12,
        source_dirty: ['private/source/path.ts'],
        error: 'raw remote failure and host details',
        key_hash: 'never-project-this-secret',
        created_at: '2026-08-14T10:00:00.000Z',
        updated_at: '2026-08-14T10:01:00.000Z',
      })
    )
    const page = await new MobileFactoryStatus(deps).list(device)
    expect(page.items).toHaveLength(1)
    expect(page.items[0]?.candidates[0]).toMatchObject({
      roster: 'deepestseek',
      state: 'completed',
      dirtyChangeCount: 1,
      reviewReady: true,
      error: 'Factory run could not finish.',
    })
    const serialized = JSON.stringify(page)
    expect(serialized).not.toContain('private-run-name')
    expect(serialized).not.toContain('private/source')
    expect(serialized).not.toContain('raw remote')
    expect(serialized).not.toContain('never-project')
  })
})
