import { describe, expect, it, vi } from 'vitest'
import { registerGitIpc } from '../electron/git/ipc'
import { registerPtyIpc } from '../electron/ipc/pty'
import { IPC } from '../src/lib/ipc'

type Handler = (event: unknown, ...args: unknown[]) => unknown

function setup() {
  const handlers = new Map<string, Handler>()
  const workspaceOperation = vi.fn(
    async (
      _id: string,
      _root: string,
      _cwd: string,
      request: { command?: string; operation?: string }
    ) => {
      if (request.command?.includes('git diff --cached')) return ''
      return '## main...origin/main\0'
    }
  )
  const ipcMain = {
    handle: (channel: string, listener: Handler) => handlers.set(channel, listener),
    on: () => undefined,
  }
  registerGitIpc({
    ipcMain: ipcMain as never,
    getCwd: () => 'ssh://connection-1/home/user/repo',
    getDeferredWorkspace: () => null,
    getGitHost: async () => {
      throw new Error('local Git host must not be used for SSH Workspace')
    },
    restartGitMonitoring: async () => undefined,
    filterBlockedPaths: (paths: string[]) => ({ allowed: paths, blocked: [] }),
    confirmHighRiskMutation: async () => false,
    getCommitAgentContext: async () => undefined,
    getRemoteConnections: () => ({ workspaceOperation }) as never,
  })
  return { handlers, workspaceOperation }
}

describe('SSH Workspace Git routing', () => {
  it('routes review status and staged diff through the remote operation', async () => {
    const { handlers, workspaceOperation } = setup()
    await handlers.get(IPC.GIT_STATUS)?.({}, 'ssh://connection-1/home/user/repo')
    await handlers.get(IPC.GIT_STAGED_DIFF)?.({}, {})
    expect(workspaceOperation).toHaveBeenCalledTimes(2)
    expect(workspaceOperation.mock.calls.map((call) => call[3].operation)).toEqual(['bash', 'bash'])
  })

  it('does not fall through to local Git for unsupported remote mutations', async () => {
    const { handlers } = setup()
    await expect(handlers.get(IPC.GIT_STAGE)?.({}, { path: 'src/app.ts' })).rejects.toThrow(
      'not available yet'
    )
  })
})

describe('SSH Workspace terminal routing', () => {
  it('routes PTY creation and lifecycle events to the main-owned remote host', async () => {
    const handlers = new Map<string, Handler>()
    const remote = {
      create: vi.fn(async () => 'remote-pty-1'),
      write: vi.fn(),
      resize: vi.fn(),
      close: vi.fn(),
    }
    registerPtyIpc({
      ipcMain: {
        handle: (channel: string, listener: Handler) => handlers.set(channel, listener),
        on: (channel: string, listener: Handler) => handlers.set(channel, listener),
      } as never,
      hasPtyHost: () => false,
      getPtyHost: async () => undefined as never,
      getRemotePtyHost: () => remote as never,
      getCwd: () => 'ssh://connection-1/home/user/repo',
    })
    await handlers.get(IPC.PTY_CREATE)?.(
      {},
      { cwd: 'ssh://connection-1/home/user/repo', cols: 80, rows: 24 }
    )
    handlers.get(IPC.PTY_WRITE)?.({}, { id: 'remote-pty-1', data: 'pwd\r' })
    handlers.get(IPC.PTY_RESIZE)?.({}, { id: 'remote-pty-1', cols: 100, rows: 30 })
    handlers.get(IPC.PTY_CLOSE)?.({}, { id: 'remote-pty-1' })
    expect(remote.create).toHaveBeenCalled()
    expect(remote.write).toHaveBeenCalledWith('remote-pty-1', 'pwd\r')
    expect(remote.resize).toHaveBeenCalledWith('remote-pty-1', 100, 30)
    expect(remote.close).toHaveBeenCalledWith('remote-pty-1')
  })
})
