import { GitReadError } from './gitErrors'
import { mobileGitLiteralPathspec } from './gitPathspec'
import { runMobileGit } from './gitProcess'
import {
  MOBILE_GIT_MAX_SOURCE_BYTES,
  type MobileGitStageEntry,
  type MobileGitStageSource,
} from './gitSource'
import { assertLocalGitRepository } from './localGit'
import type { WorkspaceRoot } from './workspaceIdentity'

const MOBILE_GIT_MUTATION_OUTPUT_BYTES = 8 * 1024
const MOBILE_GIT_MUTATION_OPTIONS = [
  '-c',
  'core.fsmonitor=false',
  '--no-optional-locks',
  '--no-pager',
] as const
const GIT_OBJECT_ID = /^[a-f0-9]{40,64}$/u

/**
 * Runs synchronously after all captured blobs are durable, immediately before
 * the index-changing Git process starts. It may throw a typed authority error,
 * returns whether authority remains present, and must not return a promise.
 */
export type MobileGitFinalPermit = () => boolean

interface PreparedMobileGitStage {
  kind: 'stage'
  root: WorkspaceRoot
  indexInfo: Buffer
}

interface PreparedMobileGitUnstage {
  kind: 'unstage'
  root: WorkspaceRoot
  args: readonly string[]
}

export type PreparedMobileGitMutation = PreparedMobileGitStage | PreparedMobileGitUnstage

/** Fixed, captured-byte index mutations. Inputs are server-resolved, never wire paths. */
export class LocalGitMutations {
  /**
   * Completes every asynchronous input and repository check before the caller
   * takes its final status snapshot.
   */
  async prepareStage(
    root: WorkspaceRoot,
    entries: readonly MobileGitStageEntry[]
  ): Promise<PreparedMobileGitMutation> {
    assertUniquePaths(entries.map((entry) => entry.displayPath))
    await assertLocalGitRepository(root)
    const [objectIdLength, trackFileMode] = await Promise.all([
      this.objectIdLength(root),
      this.trackFileMode(root),
    ])
    const indexInfo = await this.indexInfo(root, entries, objectIdLength, trackFileMode)
    return { kind: 'stage', root, indexInfo }
  }

  /** Preflights the immutable HEAD or unborn reset operation before final review. */
  async prepareUnstage(
    root: WorkspaceRoot,
    displayPaths: readonly string[],
    capturedHead: string
  ): Promise<PreparedMobileGitMutation> {
    assertUniquePaths(displayPaths)
    await assertLocalGitRepository(root)
    return {
      kind: 'unstage',
      root,
      args: [
        ...MOBILE_GIT_MUTATION_OPTIONS,
        ...(capturedHead === 'unborn'
          ? ['rm', '--cached', '--ignore-unmatch', '--']
          : ['reset', '--mixed', requireObjectId(capturedHead), '--']),
        ...displayPaths.map(mobileGitLiteralPathspec),
      ],
    }
  }

  /**
   * Starts the fixed index operation in the same synchronous turn as its
   * authority permit. Do not make this method async or add work before the
   * `runMobileGit` call: the caller's final snapshot is already stale after
   * that boundary.
   */
  execute(mutation: PreparedMobileGitMutation, finalPermit: MobileGitFinalPermit): Promise<void> {
    try {
      invokeFinalPermit(finalPermit)
    } catch (error) {
      return Promise.reject(error)
    }
    switch (mutation.kind) {
      case 'stage':
        return runMobileGit(
          mutation.root.canonicalPath,
          [...MOBILE_GIT_MUTATION_OPTIONS, 'update-index', '-z', '--index-info'],
          MOBILE_GIT_MUTATION_OUTPUT_BYTES,
          [0],
          mutation.indexInfo
        ).then(() => assertLocalGitRepository(mutation.root))
      case 'unstage':
        return runMobileGit(
          mutation.root.canonicalPath,
          mutation.args,
          MOBILE_GIT_MUTATION_OUTPUT_BYTES
        ).then(() => assertLocalGitRepository(mutation.root))
      default: {
        const _exhaustive: never = mutation
        return _exhaustive
      }
    }
  }

  private async indexInfo(
    root: WorkspaceRoot,
    entries: readonly MobileGitStageEntry[],
    objectIdLength: number,
    trackFileMode: boolean
  ): Promise<Buffer> {
    const records: Buffer[] = []
    for (const entry of entries) {
      const header = entry.source
        ? `${await this.stageMode(root, entry.displayPath, entry.source, trackFileMode)} ${await this.writeCapturedBlob(root, entry.displayPath, entry.source)}\t`
        : `0 ${'0'.repeat(objectIdLength)}\t`
      records.push(
        Buffer.from(header, 'ascii'),
        Buffer.from(entry.displayPath, 'utf8'),
        Buffer.from('\0')
      )
    }
    return Buffer.concat(records)
  }

  private async stageMode(
    root: WorkspaceRoot,
    displayPath: string,
    source: MobileGitStageSource,
    trackFileMode: boolean
  ): Promise<'100644' | '100755'> {
    if (trackFileMode) return source.mode
    return (await this.stageZeroMode(root, displayPath)) ?? source.mode
  }

  private async stageZeroMode(
    root: WorkspaceRoot,
    displayPath: string
  ): Promise<'100644' | '100755' | null> {
    const result = await runMobileGit(
      root.canonicalPath,
      [
        ...MOBILE_GIT_MUTATION_OPTIONS,
        'ls-files',
        '--stage',
        '-z',
        '--',
        mobileGitLiteralPathspec(displayPath),
      ],
      1024
    )
    for (const record of decodeGitText(result.stdout).split('\0')) {
      const header = record.split('\t', 1)[0] ?? ''
      const [mode, objectId, stage] = header.split(' ')
      if (stage !== '0' || !objectId || !GIT_OBJECT_ID.test(objectId)) continue
      if (mode === '100644' || mode === '100755') return mode
    }
    return null
  }

  private async writeCapturedBlob(
    root: WorkspaceRoot,
    displayPath: string,
    source: MobileGitStageSource
  ): Promise<string> {
    if (
      source.bytes.byteLength > MOBILE_GIT_MAX_SOURCE_BYTES ||
      (source.mode !== '100644' && source.mode !== '100755')
    )
      throw new GitReadError('resource_unavailable')
    // `--path` plus `--filters` applies normal clean filters to captured stdin
    // bytes; it never asks Git to reopen the worktree path.
    const result = await runMobileGit(
      root.canonicalPath,
      [
        ...MOBILE_GIT_MUTATION_OPTIONS,
        'hash-object',
        '-w',
        `--path=${displayPath}`,
        '--filters',
        '--stdin',
      ],
      128,
      [0],
      source.bytes
    )
    const objectId = decodeObjectId(result.stdout)
    return objectId
  }

  private async objectIdLength(root: WorkspaceRoot): Promise<number> {
    const result = await runMobileGit(
      root.canonicalPath,
      [...MOBILE_GIT_MUTATION_OPTIONS, 'rev-parse', '--show-object-format'],
      16
    )
    const format = decodeGitText(result.stdout).trim()
    switch (format) {
      case 'sha1':
        return 40
      case 'sha256':
        return 64
      default:
        throw new GitReadError('project_unavailable')
    }
  }

  private async trackFileMode(root: WorkspaceRoot): Promise<boolean> {
    const result = await runMobileGit(
      root.canonicalPath,
      [...MOBILE_GIT_MUTATION_OPTIONS, 'config', '--bool', '--get', 'core.filemode'],
      16,
      [0, 1]
    )
    if (result.exitCode === 1) return process.platform !== 'win32'
    switch (decodeGitText(result.stdout).trim()) {
      case 'true':
        return true
      case 'false':
        return false
      default:
        throw new GitReadError('project_unavailable')
    }
  }
}

function invokeFinalPermit(finalPermit: MobileGitFinalPermit): void {
  const result: unknown = finalPermit()
  if (isThenable(result)) throw new GitReadError('project_unavailable')
  if (result !== true) throw new GitReadError('scope_denied')
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'then' in value &&
    typeof value.then === 'function'
  )
}

function assertUniquePaths(displayPaths: readonly string[]): void {
  if (displayPaths.length === 0 || new Set(displayPaths).size !== displayPaths.length)
    throw new GitReadError('resource_unavailable')
}

function requireObjectId(value: string): string {
  if (!GIT_OBJECT_ID.test(value)) throw new GitReadError('resource_unavailable')
  return value
}

function decodeObjectId(value: Buffer): string {
  const objectId = decodeGitText(value).trim()
  return requireObjectId(objectId)
}

function decodeGitText(value: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(value)
  } catch {
    throw new GitReadError('project_unavailable')
  }
}
