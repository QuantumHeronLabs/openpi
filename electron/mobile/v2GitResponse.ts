import {
  mobileGitCommitPreviewSchema,
  mobileGitCommitReceiptSchema,
  mobileGitDiffSchema,
  mobileGitMutationResultSchema,
  mobileGitPushReceiptSchema,
  mobileGitStatusPageSchema,
} from '../../src/lib/mobile/v2'

/** Drops all unexpected fields from Git responses before they enter a mobile envelope. */
export function projectGitV2Response(op: string, payload: unknown): unknown | undefined {
  if (op === 'git.status') {
    const parsed = mobileGitStatusPageSchema.safeParse(payload)
    return parsed.success
      ? parsed.data
      : {
          branch: 'HEAD',
          isDetached: true,
          area: 'unstaged',
          statusRevision: '0'.repeat(64),
          items: [],
          nextCursor: null,
          truncated: false,
        }
  }
  if (op === 'git.diff') {
    const parsed = mobileGitDiffSchema.safeParse(payload)
    return parsed.success ? parsed.data : null
  }
  if (op === 'git.stage' || op === 'git.unstage') {
    const parsed = mobileGitMutationResultSchema.safeParse(payload)
    return parsed.success ? parsed.data : null
  }
  if (op === 'git.commit.preview') {
    const parsed = mobileGitCommitPreviewSchema.safeParse(payload)
    return parsed.success ? parsed.data : null
  }
  if (op === 'git.commit' || op === 'git.commit.receipt') {
    const parsed = mobileGitCommitReceiptSchema.safeParse(payload)
    return parsed.success ? parsed.data : null
  }
  if (op === 'git.push' || op === 'git.push.receipt') {
    const parsed = mobileGitPushReceiptSchema.safeParse(payload)
    return parsed.success ? parsed.data : null
  }
  return undefined
}
