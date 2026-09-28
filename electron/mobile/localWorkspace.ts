import { isUtf8 } from 'node:buffer'
import { createHash } from 'node:crypto'
import type { Dir, Dirent } from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'
import {
  MOBILE_WORKSPACE_MAX_FILE_BYTES,
  MOBILE_WORKSPACE_MAX_READ_BYTES,
} from '../../src/lib/mobile/workspace'
import type {
  WorkspaceAdapter,
  WorkspaceDiscoveredResource,
  WorkspaceFileChunk,
  WorkspaceResourceTarget,
  WorkspaceSearchResults,
  WorkspaceTreeCursor,
  WorkspaceTreeResults,
} from './workspaceAdapter'
import { WorkspaceReadError } from './workspaceErrors'
import {
  assertWorkspaceRoot,
  openVerifiedWorkspaceFile,
  resolveWorkspaceResource,
  resolveWorkspaceRoot,
  reverifyOpenWorkspaceFile,
  sameIdentity,
  type VerifiedWorkspaceResource,
  type WorkspaceRoot,
} from './workspaceIdentity'
import { containsMobileSecret } from './workspaceSafety'

const SEARCH_MAX_BYTES = 2 * 1024 * 1024
const SEARCH_MAX_FILES = 1000
const SEARCH_MAX_RESULTS = 250
const SEARCH_MAX_MS = 750

function ensureSearchActive(startedAt: number, signal: AbortSignal): void {
  if (signal.aborted || Date.now() - startedAt > SEARCH_MAX_MS)
    throw new WorkspaceReadError('search_cancelled')
}

class LocalTreeCursor implements WorkspaceTreeCursor {
  private lookahead: WorkspaceDiscoveredResource | null | undefined
  private closed = false

  constructor(
    private readonly root: WorkspaceRoot,
    private readonly parent: VerifiedWorkspaceResource,
    private readonly dir: Dir,
    private readonly describe: (candidate: string) => Promise<WorkspaceDiscoveredResource | null>
  ) {}

  async next(limit: number): Promise<WorkspaceTreeResults> {
    if (this.closed) throw new WorkspaceReadError('resource_unavailable')
    await assertWorkspaceRoot(this.root)
    if (this.parent.displayPath) {
      const current = await resolveWorkspaceResource(this.root, this.parent.targetPath, 'directory')
      if (!sameIdentity(current.identity, this.parent.identity))
        throw new WorkspaceReadError('resource_forbidden')
    } else if (!sameIdentity(this.root.identity, this.parent.identity))
      throw new WorkspaceReadError('resource_forbidden')
    const items: WorkspaceDiscoveredResource[] = []
    while (items.length < limit) {
      const item = await this.nextResource()
      if (!item) return { items, hasMore: false }
      items.push(item)
    }
    const next = await this.nextResource()
    if (!next) return { items, hasMore: false }
    this.lookahead = next
    return { items, hasMore: true }
  }

  async close(): Promise<void> {
    if (this.closed) return
    this.closed = true
    await this.dir.close().catch(() => undefined)
  }

  private async nextResource(): Promise<WorkspaceDiscoveredResource | null> {
    if (this.lookahead !== undefined) {
      const item = this.lookahead
      this.lookahead = undefined
      return item
    }
    while (true) {
      let entry: Dirent | null
      try {
        entry = await this.dir.read()
      } catch {
        throw new WorkspaceReadError('resource_unavailable')
      }
      if (!entry) return null
      if (entry.name === '.' || entry.name === '..' || entry.isSymbolicLink()) continue
      const resource = await this.describe(path.join(this.parent.targetPath, entry.name))
      if (resource) return resource
    }
  }
}

/** Local main-process adapter with verified roots, file identities, and safe text output. */
export class LocalWorkspaceAdapter implements WorkspaceAdapter {
  resolveRoot(rootPath: string): Promise<WorkspaceRoot> {
    return resolveWorkspaceRoot(rootPath)
  }

  async openTree(
    root: WorkspaceRoot,
    directory: WorkspaceResourceTarget | null
  ): Promise<WorkspaceTreeCursor> {
    await assertWorkspaceRoot(root)
    const parent = directory
      ? await resolveWorkspaceResource(root, directory.targetPath, 'directory')
      : {
          targetPath: root.canonicalPath,
          displayPath: '',
          kind: 'directory' as const,
          size: 0,
          identity: root.identity,
        }
    let dir: Dir | null = null
    try {
      dir = await fs.opendir(parent.targetPath, { encoding: 'utf8' })
      if (directory) {
        const verified = await resolveWorkspaceResource(root, parent.targetPath, 'directory')
        if (!sameIdentity(verified.identity, parent.identity))
          throw new WorkspaceReadError('resource_forbidden')
      } else await assertWorkspaceRoot(root)
      return new LocalTreeCursor(root, parent, dir, (candidate) => this.describe(root, candidate))
    } catch (error) {
      await dir?.close().catch(() => undefined)
      if (error instanceof WorkspaceReadError) throw error
      throw new WorkspaceReadError('resource_unavailable')
    }
  }

  async search(
    root: WorkspaceRoot,
    query: string,
    signal: AbortSignal
  ): Promise<WorkspaceSearchResults> {
    await assertWorkspaceRoot(root)
    const startedAt = Date.now()
    const directories = [root.canonicalPath]
    const items: WorkspaceSearchResults['items'] = []
    let scannedBytes = 0
    let scannedFiles = 0
    while (directories.length > 0) {
      ensureSearchActive(startedAt, signal)
      await assertWorkspaceRoot(root)
      const directory = directories.pop()
      if (!directory) break
      let entries: Dir
      try {
        entries = await fs.opendir(directory, { encoding: 'utf8' })
      } catch {
        continue
      }
      for await (const entry of entries) {
        ensureSearchActive(startedAt, signal)
        if (entry.isSymbolicLink()) continue
        const resource = await this.describe(root, path.join(directory, entry.name))
        if (!resource) continue
        if (resource.kind === 'directory') {
          directories.push(resource.targetPath)
          continue
        }
        if (!resource.readable) continue
        scannedFiles += 1
        if (scannedFiles > SEARCH_MAX_FILES) return { items, truncated: true }
        let data: Buffer
        try {
          data = await this.readBounded(root, resource.targetPath)
        } catch {
          continue
        }
        scannedBytes += data.byteLength
        if (scannedBytes > SEARCH_MAX_BYTES) throw new WorkspaceReadError('search_cancelled')
        if (!isUtf8(data) || data.includes(0) || containsMobileSecret(data)) continue
        const content = data.toString('utf8')
        const match = content.indexOf(query)
        if (match < 0) continue
        items.push({ resource, snippet: snippetFor(content, match, query.length) })
        if (items.length >= SEARCH_MAX_RESULTS) return { items, truncated: true }
      }
    }
    return { items, truncated: false }
  }

  async read(
    root: WorkspaceRoot,
    resource: WorkspaceResourceTarget,
    offset: number
  ): Promise<WorkspaceFileChunk> {
    const target = await resolveWorkspaceResource(root, resource.targetPath, 'file')
    const data = await this.readBounded(root, target.targetPath)
    if (!isUtf8(data) || data.includes(0)) throw new WorkspaceReadError('binary_file')
    if (containsMobileSecret(data)) throw new WorkspaceReadError('resource_forbidden')
    if (offset > data.byteLength || !isUtf8(data.subarray(0, offset)))
      throw new WorkspaceReadError('stale_file')
    let end = Math.min(data.byteLength, offset + MOBILE_WORKSPACE_MAX_READ_BYTES)
    while (end > offset && !isUtf8(data.subarray(offset, end))) end -= 1
    if (end === offset && end < data.byteLength)
      throw new WorkspaceReadError('resource_unavailable')
    return {
      content: data.subarray(offset, end).toString('utf8'),
      offset,
      nextOffset: end < data.byteLength ? end : null,
      size: data.byteLength,
      revision: createHash('sha256').update(data).digest('hex'),
    }
  }

  private async describe(
    root: WorkspaceRoot,
    candidate: string
  ): Promise<WorkspaceDiscoveredResource | null> {
    try {
      const link = await fs.lstat(candidate)
      if (link.isSymbolicLink()) return null
      const kind = link.isDirectory() ? 'directory' : link.isFile() ? 'file' : null
      if (!kind) return null
      const resource = await resolveWorkspaceResource(root, candidate, kind)
      return {
        targetPath: resource.targetPath,
        displayPath: resource.displayPath,
        kind,
        ...(kind === 'file'
          ? { size: resource.size, readable: resource.size <= MOBILE_WORKSPACE_MAX_FILE_BYTES }
          : { readable: false }),
      }
    } catch {
      return null
    }
  }

  private async readBounded(root: WorkspaceRoot, targetPath: string): Promise<Buffer> {
    const resource = await resolveWorkspaceResource(root, targetPath, 'file')
    let handle: Awaited<ReturnType<typeof fs.open>> | null = null
    try {
      handle = await openVerifiedWorkspaceFile(root, resource)
      const before = await handle.stat()
      if (before.size > MOBILE_WORKSPACE_MAX_FILE_BYTES)
        throw new WorkspaceReadError('file_too_large')
      const data = Buffer.allocUnsafe(before.size)
      let offset = 0
      while (offset < data.byteLength) {
        const { bytesRead } = await handle.read(data, offset, data.byteLength - offset, offset)
        if (bytesRead === 0) break
        offset += bytesRead
      }
      await reverifyOpenWorkspaceFile(root, resource, handle)
      const after = await handle.stat()
      if (offset !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs)
        throw new WorkspaceReadError('stale_file')
      return data
    } catch (error) {
      if (error instanceof WorkspaceReadError) throw error
      throw new WorkspaceReadError('resource_unavailable')
    } finally {
      await handle?.close().catch(() => undefined)
    }
  }
}

function snippetFor(content: string, index: number, length: number): string {
  const start = Math.max(0, index - 160)
  const end = Math.min(content.length, index + length + 320)
  const prefix = start > 0 ? '…' : ''
  const suffix = end < content.length ? '…' : ''
  return `${prefix}${content.slice(start, end)}${suffix}`.slice(0, 512)
}
