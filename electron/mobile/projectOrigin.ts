import type { MobileProjectRef } from './store'

export interface MobileRemoteProject {
  executionMode: 'ssh-workspace' | 'persistent-runner'
}

/** Classifies stored projects without treating orphaned SSH identifiers as local paths. */
export function projectMobileOrigin(
  project: MobileProjectRef,
  remote: MobileRemoteProject | null,
  connectionAvailable: boolean
): MobileProjectRef {
  if (remote)
    return {
      ...project,
      executionKind:
        remote.executionMode === 'ssh-workspace' ? 'ssh_workspace' : 'persistent_runner',
      available: connectionAvailable,
      canCreate: false,
      canCreateWorktree: false,
    }
  if (project.workspacePath.toLocaleLowerCase().startsWith('ssh://'))
    return {
      ...project,
      executionKind: 'unavailable',
      available: false,
      canCreate: false,
      canCreateWorktree: false,
    }
  return {
    ...project,
    executionKind: 'local',
    available: true,
    canCreate: true,
    canCreateWorktree: true,
  }
}
