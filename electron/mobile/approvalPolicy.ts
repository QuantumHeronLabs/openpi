import type {
  MobileApprovalV2OperationKind,
  MobileOptionalScope,
  MobileVisibleSurface,
} from '../../src/lib/mobile/v2Scopes'

export interface MobileApprovalV2Policy {
  requiredScope: MobileOptionalScope
  allowedSurfaces: readonly MobileVisibleSurface[]
  /** A Thread surface is meaningful only with its explicit opaque thread target. */
  threadRequiredOnThreadSurface: boolean
}

const policies: Readonly<Record<string, MobileApprovalV2Policy>> = {
  'workspace.file.save': {
    requiredScope: 'workspace:write',
    allowedSurfaces: ['thread', 'file_editor'],
    threadRequiredOnThreadSurface: true,
  },
  'git.stage': {
    requiredScope: 'git:stage',
    allowedSurfaces: ['thread', 'file_diff', 'git_changes'],
    threadRequiredOnThreadSurface: true,
  },
  'git.unstage': {
    requiredScope: 'git:stage',
    allowedSurfaces: ['thread', 'file_diff', 'git_changes'],
    threadRequiredOnThreadSurface: true,
  },
  'git.commit': {
    requiredScope: 'git:commit',
    allowedSurfaces: ['thread', 'git_changes'],
    threadRequiredOnThreadSurface: true,
  },
  'git.push': {
    requiredScope: 'git:push',
    allowedSurfaces: ['thread', 'git_changes'],
    threadRequiredOnThreadSurface: true,
  },
}

export function approvalV2Policy(
  operationKind: MobileApprovalV2OperationKind
): MobileApprovalV2Policy | null {
  return policies[operationKind] ?? null
}
