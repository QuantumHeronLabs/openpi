import { readHead, readHeadRef } from './gitCommitGit'
import { GitMutationError, GitReadError } from './gitErrors'
import type { MobileGitFinalPermit } from './gitMutate'
import { runMobileGit } from './gitProcess'
import { assertLocalGitRepository } from './localGit'
import type { WorkspaceRoot } from './workspaceIdentity'

const MAX_OUTPUT_BYTES = 8 * 1024
const REMOTE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u
const REMOTE_REF = /^refs\/heads\/[A-Za-z0-9][A-Za-z0-9._/-]{0,255}$/u
type MobileGitOutput = Awaited<ReturnType<typeof runMobileGit>>

export interface MobileGitPushTarget {
  branch: string
  commitId: string
  localRef: string
  remote: string
  remoteRef: string
}

/** Captures the only remote target mobile push can use: the current branch's configured upstream. */
export async function captureMobileGitPushTarget(
  root: WorkspaceRoot
): Promise<MobileGitPushTarget> {
  await assertLocalGitRepository(root)
  const [localRef, commitId] = await Promise.all([readHeadRef(root), readHead(root)])
  if (commitId === 'unborn') throw new GitReadError('stale_git')
  const target = await readUpstream(root, localRef)
  const [finalRef, finalHead] = await Promise.all([readHeadRef(root), readHead(root)])
  if (finalRef !== localRef || finalHead !== commitId) throw new GitReadError('stale_git')
  await assertLocalGitRepository(root)
  return { branch: localRef.slice('refs/heads/'.length), commitId, localRef, ...target }
}

/** Executes an explicit non-force push to the captured upstream. Callers hold the Git mutation lock. */
export async function executeMobileGitPush(
  root: WorkspaceRoot,
  target: MobileGitPushTarget,
  finalPermit: MobileGitFinalPermit
): Promise<'completed' | 'rejected'> {
  const current = await captureMobileGitPushTarget(root)
  if (!sameTarget(current, target)) throw new GitReadError('stale_git')
  requireFinalPermit(finalPermit)
  let result: MobileGitOutput
  try {
    result = await runMobileGit(
      root.canonicalPath,
      [
        '-c',
        'core.hooksPath=/dev/null',
        '-c',
        'core.fsmonitor=false',
        '--no-optional-locks',
        '--no-pager',
        'push',
        '--porcelain',
        '--no-verify',
        target.remote,
        `${target.localRef}:${target.remoteRef}`,
      ],
      MAX_OUTPUT_BYTES,
      [0, 1]
    )
  } catch {
    throw new GitMutationError('request_outcome_unknown')
  }
  if (result.exitCode === 0) return 'completed'
  const output = new TextDecoder('utf-8', { fatal: false }).decode(result.stdout)
  if (output.split('\n').some((line) => line.startsWith('!'))) return 'rejected'
  throw new GitMutationError('request_outcome_unknown')
}

async function readUpstream(
  root: WorkspaceRoot,
  localRef: string
): Promise<Pick<MobileGitPushTarget, 'remote' | 'remoteRef'>> {
  let result: MobileGitOutput
  try {
    result = await runMobileGit(
      root.canonicalPath,
      [
        '-c',
        'core.fsmonitor=false',
        '--no-optional-locks',
        '--no-pager',
        'for-each-ref',
        '--format=%(upstream:remotename)%00%(upstream:remoteref)',
        localRef,
      ],
      1024
    )
  } catch {
    throw new GitReadError('project_unavailable')
  }
  const [remote = '', remoteRef = ''] = new TextDecoder('utf-8', { fatal: false })
    .decode(result.stdout)
    .trim()
    .split('\0', 2)
  if (!REMOTE_NAME.test(remote) || !REMOTE_REF.test(remoteRef))
    throw new GitReadError('resource_unavailable')
  return { remote, remoteRef }
}

function sameTarget(left: MobileGitPushTarget, right: MobileGitPushTarget): boolean {
  return (
    left.localRef === right.localRef &&
    left.commitId === right.commitId &&
    left.remote === right.remote &&
    left.remoteRef === right.remoteRef
  )
}

function requireFinalPermit(finalPermit: MobileGitFinalPermit): void {
  const result: unknown = finalPermit()
  if (typeof result !== 'boolean' || !result) throw new GitReadError('scope_denied')
}
