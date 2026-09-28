import type { MobileV2Request } from '../../src/lib/mobile/v2'
import type { MobileClientFeature } from './clientFeatures'
import { deterministicGatewayError, uncertainGatewayError } from './gatewayError'
import type { MobileGatewayRecovery } from './gatewaySupport'
import { GitMutationError, GitReadError } from './gitErrors'
import type { MobileGitReads } from './gitReads'
import type { MobileDevice } from './store'

type GitPayload = Extract<MobileV2Request['payload'], { op: `git.${string}` }>
type GitMutationPayload = Extract<
  GitPayload,
  { op: 'git.stage' | 'git.unstage' | 'git.commit' | 'git.push' }
>

function isGitPayload(payload: MobileV2Request['payload']): payload is GitPayload {
  return (
    payload.op === 'git.status' ||
    payload.op === 'git.diff' ||
    payload.op === 'git.stage' ||
    payload.op === 'git.unstage' ||
    payload.op === 'git.commit.preview' ||
    payload.op === 'git.commit' ||
    payload.op === 'git.commit.receipt' ||
    payload.op === 'git.push' ||
    payload.op === 'git.push.receipt'
  )
}

function isGitMutationPayload(payload: MobileV2Request['payload']): payload is GitMutationPayload {
  return (
    payload.op === 'git.stage' ||
    payload.op === 'git.unstage' ||
    payload.op === 'git.commit' ||
    payload.op === 'git.push'
  )
}

export interface MobileV2GitDispatch {
  handled: boolean
  result?: unknown
}

/** Keeps local Git review and exact-ID index mutations behind a dedicated main-owned dispatcher. */
export async function dispatchMobileV2Git(
  reads: MobileGitReads | null,
  device: MobileDevice,
  request: MobileV2Request,
  clientFeatures: readonly MobileClientFeature[]
): Promise<MobileV2GitDispatch> {
  if (!isGitPayload(request.payload)) return { handled: false }
  if (!reads)
    throw deterministicGatewayError(
      'internal_unavailable',
      'Mobile Git review is temporarily unavailable.'
    )
  try {
    return {
      handled: true,
      result: await reads.dispatch(device, request.payload, request.requestId, clientFeatures),
    }
  } catch (error) {
    if (error instanceof GitMutationError)
      throw error.uncertain
        ? uncertainGatewayError(error.code, error.safeMessage)
        : deterministicGatewayError(error.code, error.safeMessage)
    if (error instanceof GitReadError)
      throw deterministicGatewayError(error.code, error.safeMessage)
    throw deterministicGatewayError(
      'internal_unavailable',
      'Mobile Git review is temporarily unavailable.'
    )
  }
}

/** A pending index mutation can replay only its durable result; otherwise it remains unknown. */
export async function recoverMobileV2GitRequest(
  reads: MobileGitReads | null,
  device: MobileDevice,
  request: MobileV2Request,
  clientFeatures: readonly MobileClientFeature[]
): Promise<MobileGatewayRecovery> {
  if (!isGitMutationPayload(request.payload)) return { kind: 'none' }
  if (!reads) return { kind: 'unknown' }
  try {
    const recovery = await reads.recoverMutation(
      device,
      request.payload,
      request.requestId,
      clientFeatures
    )
    switch (recovery.kind) {
      case 'none':
      case 'response':
      case 'unknown':
        return recovery
      case 'in_progress':
        return {
          kind: 'error',
          code: 'request_in_progress',
          message: 'This Git change is already being applied.',
        }
      default: {
        const _exhaustive: never = recovery
        return _exhaustive
      }
    }
  } catch (error) {
    if (error instanceof GitMutationError)
      return error.uncertain
        ? { kind: 'unknown' }
        : { kind: 'error', code: error.code, message: error.safeMessage }
    if (error instanceof GitReadError)
      return { kind: 'error', code: error.code, message: error.safeMessage }
    return { kind: 'unknown' }
  }
}
