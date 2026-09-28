export type WorkspaceReadErrorCode =
  | 'origin_unavailable'
  | 'project_unavailable'
  | 'resource_unavailable'
  | 'resource_forbidden'
  | 'binary_file'
  | 'file_too_large'
  | 'stale_file'
  | 'search_cancelled'

const safeMessages: Readonly<Record<WorkspaceReadErrorCode, string>> = {
  origin_unavailable: 'This project origin is not available for mobile file access.',
  project_unavailable: 'This project is no longer available on Desktop.',
  resource_unavailable: 'This file is no longer available. Refresh and try again.',
  resource_forbidden: 'This file is not available to mobile access.',
  binary_file: 'Only UTF-8 text files can be opened on mobile.',
  file_too_large: 'This file exceeds the mobile editor size limit.',
  stale_file: 'This file changed on Desktop. Refresh and try again.',
  search_cancelled: 'Search was interrupted. Try again.',
}

/** A typed, sanitized failure that is safe to serialize through the gateway. */
export class WorkspaceReadError extends Error {
  readonly safeMessage: string

  constructor(readonly code: WorkspaceReadErrorCode) {
    super(code)
    this.name = 'WorkspaceReadError'
    this.safeMessage = safeMessages[code]
  }
}
