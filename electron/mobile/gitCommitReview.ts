import { createHash } from 'node:crypto'
import type { MobileGitCommitRequest } from '../../src/lib/mobile/v2'
import { MOBILE_GIT_MAX_COMMIT_CHANGES } from '../../src/lib/mobile/v2'
import { assertSafeGitDiff } from './gitDiff'
import { GitReadError } from './gitErrors'
import type { PreparedGitProject } from './gitReads'
import type { GitRevisionEntry, GitSnapshot, MobileGitSnapshots } from './gitSnapshot'
import type { MobileGitChangeBinding, MobileGitStore } from './gitStore'
import type { LocalGit } from './localGit'
import type { MobileDevice } from './store'

export interface MobileGitCommitReview {
  snapshot: GitSnapshot
  entries: readonly GitRevisionEntry[]
  stagedSetDigest: string
}

/**
 * Builds a commit review only when every staged entry is safe, complete, and
 * fully diffable by mobile. A hidden or truncated staged entry blocks commit.
 */
export async function readMobileGitCommitReview(
  snapshots: MobileGitSnapshots,
  local: LocalGit,
  prepared: PreparedGitProject
): Promise<MobileGitCommitReview> {
  const snapshot = await snapshots.read(prepared.root)
  if (snapshot.isDetached || snapshot.truncated) throw new GitReadError('resource_unavailable')
  const entries = snapshot.revisionEntries.filter((entry) => entry.area === 'staged')
  if (
    entries.length === 0 ||
    entries.some((entry) => entry.status === 'U') ||
    entries.length > MOBILE_GIT_MAX_COMMIT_CHANGES ||
    entries.length !== snapshot.stagedEntryCount
  )
    throw new GitReadError('resource_unavailable')

  for (const entry of entries) {
    const diff = await local.diff(prepared.root, 'staged', entry.displayPath)
    if (diff.truncated) throw new GitReadError('file_too_large')
    assertSafeGitDiff(diff.diff)
  }

  const final = await snapshots.read(prepared.root)
  if (final.statusRevision !== snapshot.statusRevision) throw new GitReadError('stale_git')
  return { snapshot, entries, stagedSetDigest: stagedSetDigest(snapshot, entries) }
}

/** Requires the submitted opaque IDs to name every and only reviewed staged path. */
export function requireMobileGitCommitBindings(
  store: MobileGitStore,
  device: MobileDevice,
  prepared: PreparedGitProject,
  payload: MobileGitCommitRequest,
  review: MobileGitCommitReview
): readonly MobileGitChangeBinding[] {
  if (
    payload.expectedStatusRevision !== review.snapshot.statusRevision ||
    payload.expectedStagedSetDigest !== review.stagedSetDigest
  )
    throw new GitReadError('stale_git')
  const bindings = payload.changeIds.map((changeId) =>
    store.requireChange(changeId, {
      deviceId: device.deviceId,
      projectId: prepared.project.projectId,
      rootKey: prepared.rootKey,
      statusRevision: review.snapshot.statusRevision,
    })
  )
  const reviewed = new Map(review.entries.map((entry) => [entry.displayPath, entry]))
  if (
    bindings.length !== review.entries.length ||
    bindings.some((binding) => {
      const entry = reviewed.get(binding.targetPath)
      return (
        binding.area !== 'staged' ||
        !entry ||
        binding.sourceHash !== entry.sourceHash ||
        binding.displayPath !== entry.displayPath
      )
    }) ||
    new Set(bindings.map((binding) => binding.targetPath)).size !== review.entries.length
  )
    throw new GitReadError('stale_git')
  return bindings
}

export function stagedSetDigest(
  snapshot: Pick<GitSnapshot, 'branch' | 'head' | 'isDetached'>,
  entries: readonly Pick<GitRevisionEntry, 'displayPath' | 'indexState'>[]
): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        'openpi-mobile-git-staged-set-v1',
        snapshot.branch,
        snapshot.head,
        snapshot.isDetached,
        [...entries]
          .sort((left, right) => left.displayPath.localeCompare(right.displayPath))
          .map((entry) => [entry.displayPath, entry.indexState]),
      ])
    )
    .digest('hex')
}
