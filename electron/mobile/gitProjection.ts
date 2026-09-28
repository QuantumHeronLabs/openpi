import { createHash } from 'node:crypto'
import { truncateMobileText } from '../../src/lib/mobile'
import { MOBILE_GIT_MAX_DIFF_BYTES } from '../../src/lib/mobile/v2'
import { GitReadError } from './gitErrors'
import { MOBILE_GIT_MAX_DIFF_OUTPUT_BYTES } from './gitProcess'
import type { MobileGitChangeBinding } from './gitStore'

export function boundedMobileUntrackedDiff(value: string): {
  diff: string
  truncated: boolean
  diffHash: string
} {
  if (Buffer.byteLength(value, 'utf8') > MOBILE_GIT_MAX_DIFF_OUTPUT_BYTES)
    throw new GitReadError('file_too_large')
  const bounded = truncateMobileText(value, MOBILE_GIT_MAX_DIFF_BYTES)
  return {
    diff: bounded.text,
    truncated: bounded.truncated,
    diffHash: createHash('sha256').update(value, 'utf8').digest('hex'),
  }
}

/** Drops opaque target ownership and server-only source hashes before a Git change is projected. */
export function projectMobileGitChange(change: MobileGitChangeBinding) {
  const {
    deviceId: _deviceId,
    projectId: _projectId,
    rootKey: _rootKey,
    statusRevision: _statusRevision,
    targetPath: _targetPath,
    sourceHash: _sourceHash,
    expiresAt: _expiresAt,
    ...projected
  } = change
  return projected
}
