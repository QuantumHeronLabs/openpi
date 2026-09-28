import type { IpcMain } from 'electron'
import {
  IPC,
  ptyCloseSchema,
  ptyCreateSchema,
  ptyResizeSchema,
  ptyWriteSchema,
} from '../../src/lib/ipc'
import type { PtyHost } from '../services/ptyHost'
import type { RemotePtyHost } from '../services/remotePtyHost'

type PtyHostInstance = InstanceType<typeof PtyHost>

interface PtyIpcDeps {
  ipcMain: IpcMain
  hasPtyHost: () => boolean
  getPtyHost: () => Promise<PtyHostInstance>
  getRemotePtyHost: () => RemotePtyHost | null
  getCwd: () => string | null
}

export function registerPtyIpc(deps: PtyIpcDeps): void {
  deps.ipcMain.handle(IPC.PTY_CREATE, async (_event, raw: unknown): Promise<string> => {
    const { cwd, cols, rows } = ptyCreateSchema.parse(raw)
    const activeCwd = deps.getCwd() ?? cwd
    if (activeCwd.startsWith('ssh://')) {
      const remote = deps.getRemotePtyHost()
      if (!remote) throw new Error('SSH terminal transport is unavailable')
      return remote.create(activeCwd, cols, rows)
    }
    return (await deps.getPtyHost()).create(cwd, cols, rows)
  })

  deps.ipcMain.on(IPC.PTY_WRITE, (_event, raw: unknown) => {
    const { id, data } = ptyWriteSchema.parse(raw)
    if (id.startsWith('remote-pty-')) {
      deps.getRemotePtyHost()?.write(id, data)
      return
    }
    if (deps.hasPtyHost()) void deps.getPtyHost().then((host) => host.write(id, data))
  })

  deps.ipcMain.on(IPC.PTY_RESIZE, (_event, raw: unknown) => {
    const { id, cols, rows } = ptyResizeSchema.parse(raw)
    if (id.startsWith('remote-pty-')) {
      deps.getRemotePtyHost()?.resize(id, cols, rows)
      return
    }
    if (deps.hasPtyHost()) void deps.getPtyHost().then((host) => host.resize(id, cols, rows))
  })

  deps.ipcMain.on(IPC.PTY_CLOSE, (_event, raw: unknown) => {
    const { id } = ptyCloseSchema.parse(raw)
    if (id.startsWith('remote-pty-')) {
      deps.getRemotePtyHost()?.close(id)
      return
    }
    if (deps.hasPtyHost()) void deps.getPtyHost().then((host) => host.close(id))
  })
}
