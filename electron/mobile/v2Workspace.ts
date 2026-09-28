import type { MobileV2Request } from '../../src/lib/mobile/v2'
import type { MobileClientFeature } from './clientFeatures'
import { deterministicGatewayError, uncertainGatewayError } from './gatewayError'
import type { MobileGatewayRecovery } from './gatewaySupport'
import type { MobileDevice } from './store'
import { WorkspaceReadError } from './workspaceErrors'
import type { MobileWorkspaceReads } from './workspaceReads'
import { WorkspaceWriteError } from './workspaceWriteError'
import type { MobileWorkspaceWrites } from './workspaceWrites'

type WorkspaceSavePayload = Extract<
  MobileV2Request['payload'],
  { op: `workspace.file.save.${string}` }
>

function isWorkspaceSavePayload(
  payload: MobileV2Request['payload']
): payload is WorkspaceSavePayload {
  return (
    payload.op === 'workspace.file.save.begin' ||
    payload.op === 'workspace.file.save.chunk' ||
    payload.op === 'workspace.file.save.commit' ||
    payload.op === 'workspace.file.save.cancel'
  )
}

export interface MobileV2WorkspaceDispatch {
  handled: boolean
  result?: unknown
}

/** Keeps the top-level v2 router a delegate while workspace reads evolve independently. */
export async function dispatchMobileV2Workspace(
  reads: MobileWorkspaceReads | null,
  writes: MobileWorkspaceWrites | null,
  device: MobileDevice,
  request: MobileV2Request,
  clientFeatures: readonly MobileClientFeature[]
): Promise<MobileV2WorkspaceDispatch> {
  if (isWorkspaceSavePayload(request.payload)) {
    if (!writes)
      throw deterministicGatewayError(
        'internal_unavailable',
        'Mobile workspace access is temporarily unavailable.'
      )
    try {
      return {
        handled: true,
        result: await writes.dispatch(device, request.payload, request.requestId, clientFeatures),
      }
    } catch (error) {
      if (error instanceof WorkspaceWriteError)
        throw error.uncertain
          ? uncertainGatewayError(error.code, error.safeMessage)
          : deterministicGatewayError(error.code, error.safeMessage)
      throw deterministicGatewayError(
        'internal_unavailable',
        'Mobile workspace access is temporarily unavailable.'
      )
    }
  }
  if (
    request.payload.op !== 'workspace.tree' &&
    request.payload.op !== 'workspace.search' &&
    request.payload.op !== 'workspace.file.read'
  )
    return { handled: false }
  if (!reads)
    throw deterministicGatewayError(
      'internal_unavailable',
      'Mobile workspace access is temporarily unavailable.'
    )
  try {
    return { handled: true, result: await reads.dispatch(device, request.payload) }
  } catch (error) {
    if (error instanceof WorkspaceReadError)
      throw deterministicGatewayError(error.code, error.safeMessage)
    throw deterministicGatewayError(
      'internal_unavailable',
      'Mobile workspace access is temporarily unavailable.'
    )
  }
}

/** Save recovery proves target commits; non-commit branches only settle pending ledger rows safely. */
export async function recoverMobileV2WorkspaceRequest(
  writes: MobileWorkspaceWrites | null,
  device: MobileDevice,
  request: MobileV2Request,
  clientFeatures: readonly MobileClientFeature[]
): Promise<MobileGatewayRecovery> {
  if (!writes || !isWorkspaceSavePayload(request.payload)) return { kind: 'none' }
  try {
    return await writes.recoverRequest(device, request.payload, request.requestId, clientFeatures)
  } catch (error) {
    if (error instanceof WorkspaceWriteError)
      return error.uncertain
        ? { kind: 'unknown' }
        : { kind: 'error', code: error.code, message: error.safeMessage }
    return { kind: 'unknown' }
  }
}
