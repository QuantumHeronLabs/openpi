import { isUtf8 } from 'node:buffer'
import { createHash, createHmac } from 'node:crypto'
import path from 'node:path'
import type { MobileGitArea, MobileGitChangeStatus } from '../../src/lib/mobile/v2'
import { isMobileGitSourceMissing, readMobileGitSource } from './gitSource'
import type { LocalGit, LocalGitFile, LocalGitStatus } from './localGit'
import type { MobileProjectRef } from './store'
import type { WorkspaceRoot } from './workspaceIdentity'
import {
  containsMobileSecret,
  isMobileWorkspacePathForbidden,
  isWithinWorkspace,
  mobileDisplayPath,
} from './workspaceSafety'

const MAX_SNAPSHOT_CHANGES = 500
export interface GitRevisionEntry extends GitSnapshotEntry {
  sourceHash: string
  indexState: string
}

export interface GitSnapshotEntry {
  displayPath: string
  status: MobileGitChangeStatus
  area: MobileGitArea
}

export interface GitSnapshot {
  branch: string
  head: string
  isDetached: boolean
  statusRevision: string
  entries: GitSnapshotEntry[]
  /** Server-only canonical details used to ensure a mutation did not disturb other reviewed paths. */
  revisionEntries: readonly GitRevisionEntry[]
  /** Raw staged records before any mobile projection filtering; commit review fails closed on a mismatch. */
  stagedEntryCount: number
  truncated: boolean
}

export function isLocalGitProject(project: MobileProjectRef): boolean {
  return (
    (project.executionKind === 'local' || project.executionKind === undefined) &&
    !project.workspacePath.toLowerCase().startsWith('ssh://')
  )
}

export function mobileGitRootKey(root: WorkspaceRoot): string {
  return `${root.identity.device.toString()}:${root.identity.inode.toString()}`
}

function hasIndexChange(value: string): boolean {
  return value !== '' && value !== ' ' && value !== '?'
}

function hasWorktreeChange(value: string): boolean {
  return value !== '' && value !== ' '
}

function changeStatus(value: string): MobileGitChangeStatus {
  switch (value) {
    case 'A':
    case 'M':
    case 'D':
    case 'R':
    case 'U':
    case '?':
      return value
    default:
      return 'M'
  }
}

function branchName(value: string): string {
  const hasControl = [...value].some((character) => {
    const code = character.codePointAt(0) ?? 0
    return code <= 0x1f || (code >= 0x7f && code <= 0x9f)
  })
  return value.length > 0 && value.length <= 256 && !hasControl ? value : 'HEAD'
}

/** Builds a content-sensitive, mobile-safe Git status snapshot under the caller's Git lock. */
export class MobileGitSnapshots {
  constructor(
    private readonly local: LocalGit,
    private readonly revisionKey: Buffer
  ) {}

  async read(root: WorkspaceRoot): Promise<GitSnapshot> {
    const status = await this.local.status(root)
    const result = await this.entries(root, status)
    const branch = branchName(status.branch)
    const statusRevision = createHmac('sha256', this.revisionKey)
      .update(
        JSON.stringify({
          branch,
          head: status.head,
          isDetached: status.isDetached,
          entries: result.entries.map((entry) => [
            entry.displayPath,
            entry.status,
            entry.area,
            entry.indexState,
            entry.sourceHash,
          ]),
        }),
        'utf8'
      )
      .digest('hex')
    return {
      branch,
      head: status.head,
      isDetached: status.isDetached,
      statusRevision,
      entries: result.entries.map(
        ({ indexState: _indexState, sourceHash: _sourceHash, ...entry }) => entry
      ),
      revisionEntries: result.entries,
      stagedEntryCount: result.stagedEntryCount,
      truncated: result.truncated,
    }
  }

  private async entries(
    root: WorkspaceRoot,
    status: LocalGitStatus
  ): Promise<{ entries: GitRevisionEntry[]; stagedEntryCount: number; truncated: boolean }> {
    const entries: GitRevisionEntry[] = []
    let truncated = false
    const stagedEntryCount = status.files.filter((file) => hasIndexChange(file.index)).length
    for (const file of status.files) {
      if (entries.length >= MAX_SNAPSHOT_CHANGES) {
        truncated = true
        break
      }
      const displayPath = await this.safeDisplayPath(root, file)
      if (!displayPath) continue
      const sourceHash = await this.sourceHash(root, displayPath, file)
      if (!sourceHash) continue
      const indexState = await this.local.indexState(root, displayPath)
      for (const [area, state] of this.areas(file)) {
        if (entries.length >= MAX_SNAPSHOT_CHANGES) {
          truncated = true
          break
        }
        entries.push({ displayPath, status: changeStatus(state), area, sourceHash, indexState })
      }
    }
    return {
      entries: entries.sort((left, right) =>
        `${left.area}:${left.displayPath}`.localeCompare(`${right.area}:${right.displayPath}`)
      ),
      stagedEntryCount,
      truncated,
    }
  }

  private areas(file: LocalGitFile): Array<[MobileGitArea, string]> {
    const areas: Array<[MobileGitArea, string]> = []
    if (hasIndexChange(file.index)) areas.push(['staged', file.index])
    if (hasWorktreeChange(file.working)) areas.push(['unstaged', file.working])
    return areas
  }

  private async safeDisplayPath(root: WorkspaceRoot, file: LocalGitFile): Promise<string | null> {
    const target = path.resolve(root.canonicalPath, file.path)
    if (!isWithinWorkspace(root.canonicalPath, target)) return null
    if (isMobileWorkspacePathForbidden(root.canonicalPath, target)) return null
    return mobileDisplayPath(root.canonicalPath, target)
  }

  private async sourceHash(
    root: WorkspaceRoot,
    displayPath: string,
    file: LocalGitFile
  ): Promise<string | null> {
    try {
      const source = await readMobileGitSource(root, displayPath)
      if (!isUtf8(source) || source.includes(0) || containsMobileSecret(source)) return null
      return createHash('sha256').update(source).digest('hex')
    } catch {
      return (file.index === 'D' || file.working === 'D') &&
        (await isMobileGitSourceMissing(root, displayPath))
        ? 'missing'
        : null
    }
  }
}
