import type { WorkspaceAdapter } from '../mobile/workspaceAdapter'
import type { RemoteConnectionManager } from './connectionManager'

export interface MobileRemoteWorkspaceTarget {
  executionKind: 'ssh_workspace' | 'persistent_runner'
  available: boolean | undefined
}

/**
 * The existing remote transport exposes decoded generic workspace reads. It
 * cannot yet prove the mobile byte, UTF-8, and stale-resource contract for all
 * origins, so it is deliberately capability-hidden rather than locally faked.
 */
export function mobileRemoteWorkspaceAdapter(
  target: MobileRemoteWorkspaceTarget,
  connections: RemoteConnectionManager | null
): WorkspaceAdapter | null {
  void target
  void connections
  return null
}
