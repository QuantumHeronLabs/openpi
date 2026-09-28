import type { MobileGitCommitRequest } from '../../src/lib/mobile/v2'
import { withGitLock } from '../git/gitLock'
import { LocalMobileGitCommitExecutor } from './gitCommitExec'
import { readMobileGitCommitReview, requireMobileGitCommitBindings } from './gitCommitReview'
import type { MobileGitCommitPermit } from './gitCommitState'
import { markMobileGitCommitUnknown } from './gitCommitState'
import type { MobileGitCommitRegistry } from './gitCommitStore'
import { GitMutationError } from './gitErrors'
import type { PreparedGitProject } from './gitReads'
import type { MobileGitSnapshots } from './gitSnapshot'
import type { MobileGitStore } from './gitStore'
import { LocalGit } from './localGit'
import type { MobileDevice } from './store'

export interface MobileGitCommitRunAuthority {
  prepareForLock(
    device: MobileDevice,
    projectId: string,
    expected: PreparedGitProject,
    requiredScope: 'git:commit'
  ): Promise<PreparedGitProject>
  snapshots: MobileGitSnapshots
  store: MobileGitStore
  receipts: MobileGitCommitRegistry
}

export interface MobileGitCommitRun {
  commitId: string
  device: MobileDevice
  payload: MobileGitCommitRequest
  permit: MobileGitCommitPermit
  initial: PreparedGitProject
  decision: Promise<'approve' | 'deny'>
  finalPermit: () => boolean
}

/** Executes an approved exact-review commit while retaining the shared Git lock. */
export class MobileGitCommitRunner {
  private readonly local = new LocalGit()
  private readonly executor = new LocalMobileGitCommitExecutor()

  constructor(private readonly authority: MobileGitCommitRunAuthority) {}

  async run(input: MobileGitCommitRun): Promise<void> {
    try {
      if ((await input.decision) !== 'approve') {
        this.authority.receipts.deny(input.commitId)
        return
      }
      await withGitLock(input.initial.root.canonicalPath, async () => this.commitLocked(input), {
        waitForSettlement: true,
      })
    } catch {
      markMobileGitCommitUnknown(this.authority.receipts, input.commitId)
    }
  }

  private async commitLocked(input: MobileGitCommitRun): Promise<void> {
    const prepared = await this.authority.prepareForLock(
      input.device,
      input.payload.projectId,
      input.initial,
      'git:commit'
    )
    const review = await readMobileGitCommitReview(this.authority.snapshots, this.local, prepared)
    requireMobileGitCommitBindings(
      this.authority.store,
      input.device,
      prepared,
      input.payload,
      review
    )
    const expectation = await this.executor.capture(prepared.root)
    // Capture may race a non-OpenPi Git writer. Re-read the full safe manifest
    // after it so the fixed tree is demonstrably the exact reviewed set.
    const finalReview = await readMobileGitCommitReview(
      this.authority.snapshots,
      this.local,
      prepared
    )
    requireMobileGitCommitBindings(
      this.authority.store,
      input.device,
      prepared,
      input.payload,
      finalReview
    )
    this.authority.receipts.markExecuting(input.commitId)
    const committed = await this.executor.execute({
      root: prepared.root,
      ...expectation,
      message: input.payload.message,
      finalPermit: input.finalPermit,
    })
    const after = await this.authority.snapshots.read(prepared.root)
    if (after.head !== committed.commitId) throw new GitMutationError('request_outcome_unknown')
    this.authority.receipts.complete(input.commitId, {
      receiptId: input.commitId,
      projectId: input.payload.projectId,
      statusRevision: after.statusRevision,
      committedAt: new Date().toISOString(),
    })
  }
}
