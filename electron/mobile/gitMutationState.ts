import type { MobileGitMutationOperation, MobileGitMutationResult } from '../../src/lib/mobile/v2'
import { GitReadError } from './gitErrors'
import type { GitSnapshot } from './gitSnapshot'
import type { MobileGitStageEntry } from './gitSource'
import type { MobileGitChangeBinding } from './gitStore'

export interface MobileGitMutationResponseBinding {
  operation: MobileGitMutationOperation
  projectId: string
  changeIds: readonly string[]
}

/** Ensures the review snapshot stayed identical while a mutation was prepared. */
export function requireFinalGitMutationSnapshot(
  before: GitSnapshot,
  final: GitSnapshot,
  changes: readonly MobileGitChangeBinding[],
  stageEntries: readonly MobileGitStageEntry[]
): void {
  if (final.statusRevision !== before.statusRevision || final.head !== before.head)
    throw new GitReadError('stale_git')
  for (const change of changes) {
    const current = final.revisionEntries.find(
      (entry) => entry.displayPath === change.displayPath && entry.area === change.area
    )
    if (!current || current.sourceHash !== change.sourceHash) throw new GitReadError('stale_git')
  }
  for (const entry of stageEntries) {
    const change = changes.find((candidate) => candidate.targetPath === entry.displayPath)
    if (!change || (entry.source?.sha256 ?? 'missing') !== change.sourceHash)
      throw new GitReadError('stale_git')
  }
}

/** Compares only review paths which the mutation must leave untouched. */
export function sameUnselectedGitState(
  before: GitSnapshot,
  after: GitSnapshot,
  selectedPaths: ReadonlySet<string>
): boolean {
  const comparable = (snapshot: GitSnapshot) =>
    snapshot.revisionEntries
      .filter((entry) => !selectedPaths.has(entry.displayPath))
      .map((entry) => [
        entry.displayPath,
        entry.status,
        entry.area,
        entry.sourceHash,
        entry.indexState,
      ])
  return JSON.stringify(comparable(before)) === JSON.stringify(comparable(after))
}

export function matchesGitMutationResponse(
  response: MobileGitMutationResult,
  binding: MobileGitMutationResponseBinding
): boolean {
  return (
    response.operation === binding.operation &&
    response.projectId === binding.projectId &&
    JSON.stringify([...response.changeIds].sort()) === JSON.stringify([...binding.changeIds].sort())
  )
}
