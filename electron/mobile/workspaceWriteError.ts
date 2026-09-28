import type { MobileErrorCode } from '../../src/lib/mobile'

export type WorkspaceWriteErrorCode = Extract<
  MobileErrorCode,
  | 'scope_denied'
  | 'project_unavailable'
  | 'origin_unavailable'
  | 'resource_unavailable'
  | 'resource_forbidden'
  | 'binary_file'
  | 'file_too_large'
  | 'stale_file'
  | 'payload_too_large'
  | 'invalid_request'
  | 'request_in_progress'
  | 'request_outcome_unknown'
  | 'internal_unavailable'
>

const messages: Record<WorkspaceWriteErrorCode, string> = {
  scope_denied: 'Device scope does not permit this request.',
  project_unavailable: 'This project is no longer available.',
  origin_unavailable: 'This project origin is unavailable on mobile.',
  resource_unavailable: 'This file is no longer available. Refresh and try again.',
  resource_forbidden: 'This file is not available for mobile editing.',
  binary_file: 'Only UTF-8 text files can be edited on mobile.',
  file_too_large: 'This file is too large for mobile editing.',
  stale_file: 'This file changed on Desktop. Review it and try again.',
  payload_too_large: 'The submitted file is too large.',
  invalid_request: 'The save request is invalid. Refresh and try again.',
  request_in_progress: 'This save is still in progress.',
  request_outcome_unknown: 'Desktop could not confirm the save result. Do not retry automatically.',
  internal_unavailable: 'Desktop is temporarily unavailable.',
}

export class WorkspaceWriteError extends Error {
  readonly safeMessage: string

  constructor(
    readonly code: WorkspaceWriteErrorCode,
    readonly uncertain = false
  ) {
    super(messages[code])
    this.name = 'WorkspaceWriteError'
    this.safeMessage = messages[code]
  }
}
