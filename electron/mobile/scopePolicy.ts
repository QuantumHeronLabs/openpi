import {
  type MobileEditorGrantBundle,
  type MobileOptionalScope,
  mobileOptionalScopeValues,
} from '../../src/lib/mobile/v2Scopes'

/** The legacy mobile pairing baseline. Optional editor grants never join it. */
export const baselineMobileScopes = [
  'threads:read',
  'threads:prompt',
  'threads:queue',
  'threads:steer',
  'threads:abort',
  'threads:manage',
  'threads:create',
  'threads:modes',
  'threads:side',
  'runs:read',
  'runs:input',
  'runs:pause',
  'runs:resume',
  'models:select',
  'review:read',
  'review:comment',
  'attachments:upload',
  'resources:read',
  'attention:read',
  'usage:read',
  'operations:read',
  'approvals:resolve',
  'control:pause',
] as const

export const optionalMobileEditorScopes = mobileOptionalScopeValues

/** Desktop-confirmed bundles preserve the dependency closure of each capability. */
export const mobileEditorGrantBundles = {
  editor_read: ['workspace:read', 'git:read'],
  editor_write: ['workspace:read', 'workspace:write', 'git:read', 'approvals:v2'],
  git_stage: ['workspace:read', 'workspace:write', 'git:read', 'git:stage', 'approvals:v2'],
  git_commit: [
    'workspace:read',
    'workspace:write',
    'git:read',
    'git:stage',
    'git:commit',
    'approvals:v2',
  ],
  git_push: [
    'workspace:read',
    'workspace:write',
    'git:read',
    'git:stage',
    'git:commit',
    'git:push',
    'approvals:v2',
  ],
  agent_tools: [
    'workspace:read',
    'workspace:write',
    'git:read',
    'git:stage',
    'git:commit',
    'git:push',
    'approvals:v2',
    'agent:tools',
  ],
} as const satisfies Record<MobileEditorGrantBundle, readonly MobileOptionalScope[]>

export function scopesForEditorGrantBundle(
  bundle: MobileEditorGrantBundle
): readonly MobileOptionalScope[] {
  return mobileEditorGrantBundles[bundle]
}

export function isOptionalMobileScope(value: string): value is MobileOptionalScope {
  return optionalMobileEditorScopes.includes(value as MobileOptionalScope)
}
