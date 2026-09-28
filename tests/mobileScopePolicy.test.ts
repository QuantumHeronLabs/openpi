import { describe, expect, it } from 'vitest'
import { scopesForEditorGrantBundle } from '../electron/mobile/scopePolicy'

describe('mobile editor grant bundles', () => {
  it('keeps existing grants free of implicit agent execution authority', () => {
    for (const bundle of [
      'editor_read',
      'editor_write',
      'git_stage',
      'git_commit',
      'git_push',
    ] as const)
      expect(scopesForEditorGrantBundle(bundle)).not.toContain('agent:tools')
  })

  it('offers agent tooling only through the explicit complete owner bundle', () => {
    expect(scopesForEditorGrantBundle('agent_tools')).toEqual([
      'workspace:read',
      'workspace:write',
      'git:read',
      'git:stage',
      'git:commit',
      'git:push',
      'approvals:v2',
      'agent:tools',
    ])
  })
})
