import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { MobileDevice } from '../electron/mobile/store'
import {
  authorizeMobileAgentTool,
  isCurrentMobileToolBinding,
} from '../electron/mobile/toolAuthority'
import type { RemotePolicyRequest } from '../electron/pi/sidecarTypes'

let workspace = ''
let outside = ''

const device: MobileDevice = {
  deviceId: 'device-1',
  displayName: 'Tablet',
  scopes: ['workspace:read', 'workspace:write', 'git:read', 'agent:tools'],
  revoked: false,
  lastSeenAt: null,
}

function request(
  toolName: string,
  input: unknown,
  mode: 'ask' | 'plan' | 'goal' = 'ask'
): RemotePolicyRequest {
  return {
    requestId: 'request-1',
    context: {
      origin: 'mobile',
      deviceId: device.deviceId,
      requestId: 'turn-1',
      threadId: 'thread-1',
      epoch: 1,
      mode,
      workspaceTrusted: true,
    },
    toolName,
    toolCallId: 'call-1',
    operationHash: 'a'.repeat(64),
    reason: 'outside grant',
    input,
  }
}

async function allowed(
  value: RemotePolicyRequest,
  override: Partial<MobileDevice> = {},
  remoteWorkspace = false,
  activeGoalRun = false
): Promise<boolean> {
  return authorizeMobileAgentTool(value, {
    device: { ...device, ...override },
    workspacePath: workspace,
    remoteWorkspace,
    activeGoalRun,
  })
}

beforeEach(async () => {
  workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'openpi-mobile-tool-'))
  outside = await fs.mkdtemp(path.join(os.tmpdir(), 'openpi-mobile-outside-'))
  await fs.mkdir(path.join(workspace, 'src'))
  await fs.writeFile(path.join(workspace, 'src', 'main.ts'), 'export const value = 1\n')
})

afterEach(async () => {
  if (workspace) await fs.rm(workspace, { recursive: true, force: true })
  if (outside) await fs.rm(outside, { recursive: true, force: true })
})

describe('durable mobile agent tool authority', () => {
  it('accepts the mobile thread mapped to the current sidecar runtime', () => {
    const mobile = { sessionPath: 'original.jsonl', sessionId: 'session-1' }
    expect(isCurrentMobileToolBinding('runtime-1', workspace, 'mobile-1', mobile, mobile)).toBe(
      true
    )
    expect(
      isCurrentMobileToolBinding(
        'runtime-1',
        workspace,
        'mobile-1',
        { sessionPath: 'detached.jsonl', sessionId: 'session-1' },
        mobile
      )
    ).toBe(true)
    expect(
      isCurrentMobileToolBinding(
        'runtime-1',
        workspace,
        'mobile-1',
        { sessionPath: 'other.jsonl', sessionId: 'session-2' },
        mobile
      )
    ).toBe(false)
    expect(isCurrentMobileToolBinding('runtime-1', null, 'runtime-1', mobile, mobile)).toBe(false)
  })

  it('allows contained reads and writes with the explicit current grant', async () => {
    await expect(allowed(request('read', { path: 'src/main.ts' }))).resolves.toBe(true)
    await expect(allowed(request('edit', { path: 'src/main.ts' }))).resolves.toBe(true)
    await expect(allowed(request('write', { path: 'src/new.ts' }))).resolves.toBe(true)
  })

  it('fails closed after downgrade, revocation, or for remote adapters', async () => {
    await expect(allowed(request('read', { path: 'src/main.ts' }), { scopes: [] })).resolves.toBe(
      false
    )
    await expect(
      allowed(request('read', { path: 'src/main.ts' }), { revoked: true })
    ).resolves.toBe(false)
    await expect(allowed(request('read', { path: 'src/main.ts' }), {}, true)).resolves.toBe(false)
  })

  it('rejects traversal and protected credential paths', async () => {
    await expect(allowed(request('read', { path: '..' }))).resolves.toBe(false)
    await expect(allowed(request('write', { path: '.env' }))).resolves.toBe(false)
    await expect(allowed(request('read', { path: '.git/config' }))).resolves.toBe(false)
  })

  it('rejects a workspace junction that resolves outside the granted root', async () => {
    await fs.writeFile(path.join(outside, 'outside.ts'), 'private\n')
    await fs.symlink(outside, path.join(workspace, 'linked'), 'junction')

    await expect(allowed(request('read', { path: 'linked/outside.ts' }))).resolves.toBe(false)
  })

  it('allows exact validation and Git inspection but rejects arbitrary shell', async () => {
    await expect(allowed(request('bash', { command: 'npm run check' }))).resolves.toBe(true)
    await expect(allowed(request('bash', { command: 'git status --porcelain' }))).resolves.toBe(
      true
    )
    await expect(allowed(request('bash', { command: 'npm install' }))).resolves.toBe(false)
    await expect(allowed(request('bash', { command: 'npm test && whoami' }))).resolves.toBe(false)
  })

  it('allows a compound command only when every segment stays in the durable grant', async () => {
    const shellWorkspace = workspace.replaceAll('\\', '/')
    await expect(
      allowed(
        request('bash', {
          command: `cd ${shellWorkspace} && printf '%s\\n' '--- branch ---' && git branch --show-current && printf '%s\\n' '--- status ---' && git status --porcelain && printf '%s\\n' '--- check ---' && npm run check`,
        })
      )
    ).resolves.toBe(true)
    await expect(
      allowed(request('bash', { command: `cd ${shellWorkspace} && npm run check && whoami` }))
    ).resolves.toBe(false)
  })

  it('allows only first-party Run coordination tools in Goal mode', async () => {
    for (const toolName of [
      'openpi_report_run_checkpoint',
      'openpi_report_run_outcome',
      'openpi_request_run_input',
    ]) {
      await expect(allowed(request(toolName, {}, 'goal'))).resolves.toBe(true)
      await expect(allowed(request(toolName, {}, 'ask'))).resolves.toBe(false)
      await expect(allowed(request(toolName, {}, 'ask'), {}, false, true)).resolves.toBe(true)
    }
    await expect(allowed(request('third_party_custom_tool', {}, 'goal'))).resolves.toBe(false)
  })

  it('keeps Plan mode read-only even with the durable grant', async () => {
    await expect(allowed(request('read', { path: 'src/main.ts' }, 'plan'))).resolves.toBe(true)
    await expect(allowed(request('edit', { path: 'src/main.ts' }, 'plan'))).resolves.toBe(false)
    await expect(allowed(request('bash', { command: 'npm run check' }, 'plan'))).resolves.toBe(
      false
    )
  })
})
