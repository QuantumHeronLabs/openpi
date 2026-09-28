import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { truncateMobileText } from '../../src/lib/mobile'
import type { MobileGitArea } from '../../src/lib/mobile/v2'
import { MOBILE_GIT_MAX_DIFF_BYTES } from '../../src/lib/mobile/v2'
import { GitReadError } from './gitErrors'
import { mobileGitLiteralPathspec } from './gitPathspec'
import {
  MOBILE_GIT_MAX_DIFF_OUTPUT_BYTES,
  MOBILE_GIT_MAX_STATUS_OUTPUT_BYTES,
  runMobileGit,
} from './gitProcess'
import { assertWorkspaceRoot, type WorkspaceRoot } from './workspaceIdentity'
import { isWithinWorkspace } from './workspaceSafety'

export interface LocalGitFile {
  path: string
  from: string | null
  index: string
  working: string
}

export interface LocalGitStatus {
  branch: string
  head: string
  isDetached: boolean
  files: LocalGitFile[]
}

export interface LocalGitDiff {
  diff: string
  truncated: boolean
  diffHash: string
}

const MOBILE_GIT_READ_OPTIONS = [
  '-c',
  'core.fsmonitor=false',
  '--no-optional-locks',
  '--no-pager',
] as const

function samePath(left: string, right: string): boolean {
  const normalizedLeft = path.resolve(left)
  const normalizedRight = path.resolve(right)
  return process.platform === 'win32'
    ? normalizedLeft.toLowerCase() === normalizedRight.toLowerCase()
    : normalizedLeft === normalizedRight
}

export async function assertLocalGitRepository(root: WorkspaceRoot): Promise<void> {
  await assertWorkspaceRoot(root)
  try {
    const [reportedRoot, reportedGitDirectory] = await Promise.all([
      readMobileGitText(root.canonicalPath, [
        ...MOBILE_GIT_READ_OPTIONS,
        'rev-parse',
        '--show-toplevel',
      ]),
      readMobileGitText(root.canonicalPath, [
        ...MOBILE_GIT_READ_OPTIONS,
        'rev-parse',
        '--absolute-git-dir',
      ]),
    ])
    const reported = reportedRoot.trim()
    if (!reported) throw new GitReadError('project_unavailable')
    const [canonicalRoot, canonicalGitDirectory] = await Promise.all([
      fs.realpath(reported),
      fs.realpath(reportedGitDirectory.trim()),
    ])
    if (
      !samePath(canonicalRoot, root.canonicalPath) ||
      !isWithinWorkspace(root.canonicalPath, canonicalGitDirectory)
    )
      throw new GitReadError('origin_unavailable')
    await assertWorkspaceRoot(root)
  } catch (error) {
    if (error instanceof GitReadError) throw error
    throw new GitReadError('project_unavailable')
  }
}

async function readMobileGitText(
  cwd: string,
  args: readonly string[],
  maxOutputBytes = 8 * 1024,
  acceptedExitCodes: readonly number[] = [0]
): Promise<string> {
  const result = await runMobileGit(cwd, args, maxOutputBytes, acceptedExitCodes)
  return decodeMobileGitText(result.stdout)
}

function decodeMobileGitText(value: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(value)
  } catch {
    throw new GitReadError('binary_file')
  }
}

/** Fixed local Git operations. All caller paths are server-generated, never wire inputs. */
export class LocalGit {
  async verify(root: WorkspaceRoot): Promise<void> {
    await assertLocalGitRepository(root)
  }

  async status(root: WorkspaceRoot): Promise<LocalGitStatus> {
    await assertLocalGitRepository(root)
    try {
      const raw = await readMobileGitText(
        root.canonicalPath,
        [
          ...MOBILE_GIT_READ_OPTIONS,
          'status',
          '--porcelain=v1',
          '--branch',
          '--untracked-files=all',
          '--no-renames',
          '-z',
        ],
        MOBILE_GIT_MAX_STATUS_OUTPUT_BYTES
      )
      const summary = parseStatus(raw)
      const head = await this.head(root.canonicalPath)
      await assertLocalGitRepository(root)
      return { ...summary, head }
    } catch (error) {
      if (error instanceof GitReadError) throw error
      throw new GitReadError('project_unavailable')
    }
  }

  async indexState(root: WorkspaceRoot, displayPath: string): Promise<string> {
    await assertLocalGitRepository(root)
    try {
      const value = await readMobileGitText(root.canonicalPath, [
        ...MOBILE_GIT_READ_OPTIONS,
        'ls-files',
        '-s',
        '--',
        mobileGitLiteralPathspec(displayPath),
      ])
      await assertLocalGitRepository(root)
      return value
    } catch (error) {
      if (error instanceof GitReadError) throw error
      throw new GitReadError('project_unavailable')
    }
  }

  async diff(root: WorkspaceRoot, area: MobileGitArea, displayPath: string): Promise<LocalGitDiff> {
    await assertLocalGitRepository(root)
    try {
      const output = await runMobileGit(
        root.canonicalPath,
        [
          '-c',
          'core.fsmonitor=false',
          '-c',
          'diff.external=',
          '-c',
          'diff.srcPrefix=a/',
          '-c',
          'diff.dstPrefix=b/',
          '-c',
          'diff.noprefix=true',
          '--no-optional-locks',
          '--no-pager',
          'diff',
          '--no-ext-diff',
          '--no-textconv',
          '--no-color',
          '--no-renames',
          '--no-relative',
          '--no-prefix',
          ...(area === 'staged' ? ['--staged'] : []),
          '--',
          mobileGitLiteralPathspec(displayPath),
        ],
        MOBILE_GIT_MAX_DIFF_OUTPUT_BYTES
      )
      if (output.stdout.includes(0)) throw new GitReadError('binary_file')
      const value = decodeMobileGitText(output.stdout)
      await assertLocalGitRepository(root)
      assertSafeDiffHeaders(value)
      const truncated = truncateMobileText(value, MOBILE_GIT_MAX_DIFF_BYTES)
      return {
        diff: truncated.text,
        truncated: truncated.truncated,
        diffHash: createHash('sha256').update(output.stdout).digest('hex'),
      }
    } catch (error) {
      if (error instanceof GitReadError) throw error
      throw new GitReadError('project_unavailable')
    }
  }

  private async head(root: string): Promise<string> {
    const result = await runMobileGit(
      root,
      [...MOBILE_GIT_READ_OPTIONS, 'rev-parse', '--verify', '--quiet', 'HEAD'],
      128,
      [0, 1]
    )
    if (result.exitCode !== 0) return 'unborn'
    const value = decodeMobileGitText(result.stdout).trim()
    return /^[a-f0-9]{40,64}$/u.test(value) ? value : 'unborn'
  }
}

function parseStatus(value: string): Omit<LocalGitStatus, 'head'> {
  let branch = 'HEAD'
  let isDetached = false
  const files: LocalGitFile[] = []
  for (const record of value.split('\u0000')) {
    if (!record) continue
    if (record.startsWith('## ')) {
      const header = record.slice(3)
      if (header.startsWith('HEAD ')) {
        branch = 'HEAD'
        isDetached = true
      } else if (header.startsWith('No commits yet on ')) {
        branch = header.slice('No commits yet on '.length)
      } else if (header.startsWith('Initial commit on ')) {
        branch = header.slice('Initial commit on '.length)
      } else {
        branch = header.split('...')[0] || 'HEAD'
      }
      continue
    }
    if (record.length < 4 || record.charAt(2) !== ' ') throw new GitReadError('project_unavailable')
    files.push({
      index: record.charAt(0),
      working: record.charAt(1),
      path: record.slice(3),
      from: null,
    })
  }
  return { branch, isDetached, files }
}

function assertSafeDiffHeaders(diff: string): void {
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      const paths = line.slice('diff --git '.length).split(' ')
      if (paths.some(isAbsoluteDiffPath)) throw new GitReadError('resource_forbidden')
    }
    if (line.startsWith('--- ') || line.startsWith('+++ ')) {
      const target = line.slice(4).split('\t')[0] ?? ''
      if (target !== '/dev/null' && isAbsoluteDiffPath(target))
        throw new GitReadError('resource_forbidden')
    }
  }
}

function isAbsoluteDiffPath(value: string): boolean {
  const normalized = value.trimStart().replace(/^"/u, '')
  return (
    normalized.startsWith('/') || normalized.startsWith('\\') || /^[a-z]:[\\/]/iu.test(normalized)
  )
}
