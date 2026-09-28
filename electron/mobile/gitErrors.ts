export type GitReadErrorCode =
  | 'scope_denied'
  | 'origin_unavailable'
  | 'project_unavailable'
  | 'resource_unavailable'
  | 'resource_forbidden'
  | 'binary_file'
  | 'file_too_large'
  | 'stale_git'

const safeMessages: Readonly<Record<GitReadErrorCode, string>> = {
  scope_denied: 'Device scope does not permit this Git request.',
  origin_unavailable: 'This project origin is not available for mobile Git review.',
  project_unavailable: 'This project is no longer available on Desktop.',
  resource_unavailable: 'This change is no longer available. Refresh and try again.',
  resource_forbidden: 'This change is not available to mobile access.',
  binary_file: 'Binary changes cannot be reviewed on mobile.',
  file_too_large: 'This change exceeds the mobile review size limit.',
  stale_git: 'Git changes on Desktop. Refresh and review the current changes.',
}

/** A typed, sanitized Git-read failure that is safe to return through the gateway. */
export class GitReadError extends Error {
  readonly safeMessage: string

  constructor(readonly code: GitReadErrorCode) {
    super(code)
    this.name = 'GitReadError'
    this.safeMessage = safeMessages[code]
  }
}

export type GitMutationErrorCode =
  | 'invalid_request'
  | 'request_in_progress'
  | 'request_outcome_unknown'

const mutationMessages: Readonly<Record<GitMutationErrorCode, string>> = {
  invalid_request: 'The Git change request is invalid. Refresh and try again.',
  request_in_progress: 'This Git change is already being applied.',
  request_outcome_unknown:
    'Desktop could not confirm the Git change result. Do not retry automatically.',
}

/** A mutation outcome is only replayable when its durable receipt proves completion. */
export class GitMutationError extends Error {
  readonly safeMessage: string

  constructor(
    readonly code: GitMutationErrorCode,
    readonly uncertain: boolean = code === 'request_outcome_unknown'
  ) {
    super(code)
    this.name = 'GitMutationError'
    this.safeMessage = mutationMessages[code]
  }
}
