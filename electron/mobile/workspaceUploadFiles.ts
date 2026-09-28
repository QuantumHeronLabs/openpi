import fs from 'node:fs/promises'
import path from 'node:path'
import type { MobileWorkspaceSaveRegistry } from './saveTypes'

const uploadIdPattern = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu

/** Keeps private staged source paths isolated from the mobile request and response layers. */
export class MobileWorkspaceUploadFiles {
  constructor(private readonly root: string) {}

  path(uploadId: string): string {
    return path.join(this.root, uploadId)
  }

  chunkPath(uploadId: string, sequence: number): string {
    return path.join(this.path(uploadId), `${sequence}.part`)
  }

  async create(uploadId: string): Promise<void> {
    await fs.mkdir(this.path(uploadId), { recursive: false })
  }

  async remove(uploadId: string): Promise<void> {
    let failure: unknown = null
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await fs.rm(this.path(uploadId), { force: true, recursive: true })
        return
      } catch (error) {
        failure = error
        await new Promise<void>((resolve) => setTimeout(resolve, (attempt + 1) * 25))
      }
    }
    throw failure instanceof Error ? failure : new Error('Unable to remove staged mobile upload.')
  }

  async initialize(saves: MobileWorkspaceSaveRegistry): Promise<void> {
    await fs.mkdir(this.root, { recursive: true })
    saves.abandonPending()
    const entries = await fs.readdir(this.root, { withFileTypes: true }).catch(() => [])
    for (const entry of entries)
      if (entry.isDirectory() && uploadIdPattern.test(entry.name)) await this.remove(entry.name)
  }
}
