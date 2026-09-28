import type { MobileGitCommitExpectation } from './gitCommitExec'
import { GitReadError } from './gitErrors'
import { removeMobileGitRefContext } from './gitHead'
import { runMobileGit } from './gitProcess'
import type { WorkspaceRoot } from './workspaceIdentity'

const MOBILE_GIT_COMMIT_OUTPUT_BYTES = 8 * 1024
const GIT_OBJECT_ID = /^[a-f0-9]{40,64}$/u
// Keep hooks disabled on the command line, including reference-transaction.
export const MOBILE_GIT_COMMIT_OPTIONS = [
  '-c',
  'core.fsmonitor=false',
  '-c',
  'commit.gpgSign=false',
  '-c',
  'core.hooksPath=/dev/null',
  '--no-optional-locks',
  '--no-pager',
] as const

export async function createFixedTreeCommit(
  root: WorkspaceRoot,
  expectation: MobileGitCommitExpectation,
  message: string
): Promise<string> {
  const result = await runMobileGit(
    root.canonicalPath,
    [
      ...MOBILE_GIT_COMMIT_OPTIONS,
      'commit-tree',
      expectation.expectedIndexTree,
      ...(expectation.expectedHead === 'unborn' ? [] : ['-p', expectation.expectedHead]),
      '--no-gpg-sign',
      '-m',
      message,
    ],
    MOBILE_GIT_COMMIT_OUTPUT_BYTES
  )
  return requireObjectId(decodeGitText(result.stdout))
}

export async function compareAndSwapRef(
  root: WorkspaceRoot,
  expectation: MobileGitCommitExpectation,
  commitId: string,
  refContext: string
): Promise<boolean> {
  try {
    const expectedValue =
      expectation.expectedHead === 'unborn' ? '0'.repeat(commitId.length) : expectation.expectedHead
    const result = await runMobileGit(
      root.canonicalPath,
      [
        ...MOBILE_GIT_COMMIT_OPTIONS,
        'update-ref',
        expectation.expectedRef,
        commitId,
        expectedValue,
      ],
      MOBILE_GIT_COMMIT_OUTPUT_BYTES,
      [0, 1, 128],
      undefined,
      { GIT_DIR: refContext }
    )
    return result.exitCode === 0
  } finally {
    await removeMobileGitRefContext(refContext)
  }
}

export async function readHeadRef(root: WorkspaceRoot): Promise<string> {
  const result = await runMobileGit(
    root.canonicalPath,
    [...MOBILE_GIT_COMMIT_OPTIONS, 'symbolic-ref', '--quiet', 'HEAD'],
    512,
    [0, 1]
  )
  if (result.exitCode === 1) throw new GitReadError('stale_git')
  const ref = decodeGitText(result.stdout).trim()
  if (
    !ref.startsWith('refs/heads/') ||
    ref.length > 512 ||
    [...ref].some((character) => (character.codePointAt(0) ?? 0) <= 0x20)
  )
    throw new GitReadError('project_unavailable')
  return ref
}

export async function readHead(root: WorkspaceRoot): Promise<string | 'unborn'> {
  const result = await runMobileGit(
    root.canonicalPath,
    [...MOBILE_GIT_COMMIT_OPTIONS, 'rev-parse', '--verify', '--quiet', 'HEAD'],
    128,
    [0, 1]
  )
  if (result.exitCode === 1) return 'unborn'
  return requireObjectId(decodeGitText(result.stdout))
}

export async function writeTree(root: WorkspaceRoot): Promise<string> {
  const result = await runMobileGit(
    root.canonicalPath,
    [...MOBILE_GIT_COMMIT_OPTIONS, 'write-tree'],
    128
  )
  return requireObjectId(decodeGitText(result.stdout))
}

export async function readTreeForRevision(root: WorkspaceRoot, revision: string): Promise<string> {
  const result = await runMobileGit(
    root.canonicalPath,
    [...MOBILE_GIT_COMMIT_OPTIONS, 'rev-parse', '--verify', '--quiet', `${revision}^{tree}`],
    128
  )
  return requireObjectId(decodeGitText(result.stdout))
}

export async function readParents(root: WorkspaceRoot, commitId: string): Promise<string[]> {
  const result = await runMobileGit(
    root.canonicalPath,
    [...MOBILE_GIT_COMMIT_OPTIONS, 'rev-list', '--parents', '-n', '1', commitId],
    512
  )
  const values = decodeGitText(result.stdout).trim().split(/\s+/u).filter(Boolean)
  if (values.shift() !== commitId || values.some((value) => !GIT_OBJECT_ID.test(value)))
    throw new GitReadError('project_unavailable')
  return values
}

function requireObjectId(value: string): string {
  const objectId = value.trim()
  if (!GIT_OBJECT_ID.test(objectId)) throw new GitReadError('project_unavailable')
  return objectId
}

function decodeGitText(value: Buffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(value)
  } catch {
    throw new GitReadError('project_unavailable')
  }
}
