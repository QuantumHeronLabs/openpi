import {
  compareAndSwapRef,
  createFixedTreeCommit,
  readHead,
  readHeadRef,
  readParents,
  readTreeForRevision,
  writeTree,
} from './gitCommitGit'
import { GitMutationError, GitReadError } from './gitErrors'
import {
  createMobileGitRefContext,
  removeMobileGitRefContext,
  withMobileGitHeadLock,
} from './gitHead'
import type { MobileGitFinalPermit } from './gitMutate'
import { assertLocalGitRepository } from './localGit'
import type { WorkspaceRoot } from './workspaceIdentity'

const MOBILE_GIT_COMMIT_MESSAGE_BYTES = 16 * 1024

/** Immutable reviewed state captured from the local index, never supplied by a mobile path. */
export interface MobileGitCommitExpectation {
  expectedRef: string
  expectedHead: string | 'unborn'
  expectedIndexTree: string
}

/** The only mutation inputs accepted by the fixed local mobile commit executor. */
export interface MobileGitCommitRequest extends MobileGitCommitExpectation {
  root: WorkspaceRoot
  message: string
  finalPermit: MobileGitFinalPermit
}

export interface MobileGitCommitResult {
  commitId: string
  tree: string
}

/**
 * Commits a pre-reviewed index tree while the caller owns the shared local Git
 * mutation lock. It never invokes `git commit`: commit-tree fixes the reviewed
 * tree, and update-ref compares the reviewed branch head before moving it.
 */
export class LocalMobileGitCommitExecutor {
  /** Captures the exact symbolic branch, HEAD, and staged index tree under the caller lock. */
  async capture(root: WorkspaceRoot): Promise<MobileGitCommitExpectation> {
    return this.captureLocked(root)
  }

  /**
   * Completes all reads and creates an unreachable fixed-tree commit before the
   * final synchronous permit. The only irreversible boundary is the CAS ref
   * update, started in the same turn as that permit. The caller owns the lock.
   */
  async execute(request: MobileGitCommitRequest): Promise<MobileGitCommitResult> {
    assertMessage(request.message)
    const current = await this.captureLocked(request.root)
    if (!sameExpectation(current, request)) throw new GitReadError('stale_git')
    await this.assertCommitCanChangeHead(request.root, current)
    const commitId = await createFixedTreeCommit(request.root, current, request.message)

    return withMobileGitHeadLock(request.root, async () => {
      const [currentRef, currentHead] = await Promise.all([
        readHeadRef(request.root),
        readHead(request.root),
      ])
      if (currentRef !== current.expectedRef || currentHead !== current.expectedHead)
        throw new GitReadError('stale_git')

      let crossedRefBoundary = false
      let refOutcomeKnownNotApplied = false
      let updateProcess: Promise<boolean>
      let refContext: string | undefined
      let updateStarted = false
      try {
        refContext = await createMobileGitRefContext(request.root, current.expectedHead)
        requireFinalPermit(request.finalPermit)
        crossedRefBoundary = true
        updateStarted = true
        // runMobileGit spawns synchronously. Do not add asynchronous work between
        // this permit and the ref CAS: an external index update cannot change the
        // already-created commit tree, and a changed branch head fails the CAS.
        updateProcess = compareAndSwapRef(request.root, current, commitId, refContext)
      } catch (error) {
        if (crossedRefBoundary) throw uncertainCommitError()
        throw error
      } finally {
        if (refContext && !updateStarted) await removeMobileGitRefContext(refContext)
      }

      try {
        if (!(await updateProcess)) {
          refOutcomeKnownNotApplied = true
          throw new GitReadError('stale_git')
        }
        return await this.verifyCommittedState(request.root, current, commitId)
      } catch (error) {
        if (refOutcomeKnownNotApplied) throw error
        throw uncertainCommitError()
      }
    })
  }

  private async captureLocked(root: WorkspaceRoot): Promise<MobileGitCommitExpectation> {
    await assertLocalGitRepository(root)
    const [expectedRef, expectedHead, expectedIndexTree] = await Promise.all([
      readHeadRef(root),
      readHead(root),
      writeTree(root),
    ])
    const [finalRef, finalHead] = await Promise.all([readHeadRef(root), readHead(root)])
    if (finalRef !== expectedRef || finalHead !== expectedHead) throw new GitReadError('stale_git')
    await assertLocalGitRepository(root)
    return { expectedRef, expectedHead, expectedIndexTree }
  }

  private async assertCommitCanChangeHead(
    root: WorkspaceRoot,
    expectation: MobileGitCommitExpectation
  ): Promise<void> {
    if (expectation.expectedHead === 'unborn') return
    if (
      (await readTreeForRevision(root, expectation.expectedHead)) === expectation.expectedIndexTree
    )
      throw new GitMutationError('invalid_request')
  }

  private async verifyCommittedState(
    root: WorkspaceRoot,
    expectation: MobileGitCommitExpectation,
    expectedCommitId: string
  ): Promise<MobileGitCommitResult> {
    await assertLocalGitRepository(root)
    const [currentRef, commitId] = await Promise.all([readHeadRef(root), readHead(root)])
    if (currentRef !== expectation.expectedRef || commitId !== expectedCommitId)
      throw uncertainCommitError()
    const [tree, parents] = await Promise.all([
      readTreeForRevision(root, commitId),
      readParents(root, commitId),
    ])
    const expectedParents = expectation.expectedHead === 'unborn' ? [] : [expectation.expectedHead]
    if (
      tree !== expectation.expectedIndexTree ||
      parents.length !== expectedParents.length ||
      parents.some((parent, index) => parent !== expectedParents[index])
    )
      throw uncertainCommitError()
    await assertLocalGitRepository(root)
    const [finalRef, finalHead] = await Promise.all([readHeadRef(root), readHead(root)])
    if (finalRef !== expectation.expectedRef || finalHead !== commitId) throw uncertainCommitError()
    return { commitId, tree }
  }
}

function sameExpectation(
  current: MobileGitCommitExpectation,
  request: MobileGitCommitRequest
): boolean {
  return (
    current.expectedRef === request.expectedRef &&
    current.expectedHead === request.expectedHead &&
    current.expectedIndexTree === request.expectedIndexTree
  )
}

function assertMessage(message: string): void {
  if (
    typeof message !== 'string' ||
    message.trim().length === 0 ||
    message.includes('\u0000') ||
    Buffer.byteLength(message, 'utf8') > MOBILE_GIT_COMMIT_MESSAGE_BYTES
  )
    throw new GitMutationError('invalid_request')
}

function requireFinalPermit(finalPermit: MobileGitFinalPermit): void {
  const result: unknown = finalPermit()
  if (isThenable(result)) throw new GitReadError('project_unavailable')
  if (result !== true) throw new GitReadError('scope_denied')
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    'then' in value &&
    typeof value.then === 'function'
  )
}

function uncertainCommitError(): GitMutationError {
  return new GitMutationError('request_outcome_unknown')
}
