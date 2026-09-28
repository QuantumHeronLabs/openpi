import type { WebContents } from 'electron'
import type { ClientChannel } from 'ssh2'
import { IPC } from '../../src/lib/ipc'
import type { RemoteConnectionManager } from '../remote/connectionManager'
import { parseRemoteWorkspace, remoteVirtualCwd } from '../remote/fileTree'

interface RemotePtyEntry {
  channel: ClientChannel
}

/** Main-owned interactive SSH terminals. Renderer receives only PTY events. */
export class RemotePtyHost {
  private readonly entries = new Map<string, RemotePtyEntry>()
  private sender: WebContents | null = null
  private nextId = 1

  constructor(private readonly connections: RemoteConnectionManager) {}

  setSender(sender: WebContents): void {
    this.sender = sender
  }

  private send(channel: string, payload: unknown): void {
    if (this.sender && !this.sender.isDestroyed()) this.sender.send(channel, payload)
  }

  async create(cwd: string, cols: number, rows: number): Promise<string> {
    const workspace = parseRemoteWorkspace(cwd)
    if (!workspace) throw new Error('Invalid SSH workspace terminal cwd')
    const id = `remote-pty-${this.nextId++}`
    const channel = await this.connections.openWorkspaceTerminal(
      workspace.connectionId,
      workspace.root,
      remoteVirtualCwd(workspace.connectionId, workspace.root),
      cols,
      rows
    )
    this.entries.set(id, { channel })
    channel.on('data', (data: Buffer) =>
      this.send(IPC.PTY_DATA, { id, data: data.toString('utf8') })
    )
    channel.on('close', () => {
      this.entries.delete(id)
      this.send(IPC.PTY_EXIT, { id, code: 0 })
    })
    channel.stderr.on('data', (data: Buffer) =>
      this.send(IPC.PTY_DATA, { id, data: data.toString('utf8') })
    )
    return id
  }

  write(id: string, data: string): void {
    this.entries.get(id)?.channel.write(data)
  }

  resize(id: string, cols: number, rows: number): void {
    this.entries.get(id)?.channel.setWindow(Math.max(1, rows), Math.max(1, cols), 0, 0)
  }

  close(id: string): void {
    const entry = this.entries.get(id)
    if (!entry) return
    entry.channel.close()
    this.entries.delete(id)
  }

  closeAll(): void {
    for (const entry of this.entries.values()) entry.channel.close()
    this.entries.clear()
  }
}
