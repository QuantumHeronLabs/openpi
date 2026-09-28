import { describe, expect, it } from 'vitest'
import { projectMobileOrigin } from '../electron/mobile/projectOrigin'
import type { MobileProjectRef } from '../electron/mobile/store'

const project: MobileProjectRef = {
  projectId: '11111111-1111-4111-8111-111111111111',
  workspacePath: 'C:\\workspace',
  displayName: 'Workspace',
}

describe('mobile project origin classification', () => {
  it('never falls back from an orphaned SSH identifier to local filesystem access', () => {
    const orphan = projectMobileOrigin(
      { ...project, workspacePath: 'ssh://missing-connection/project' },
      null,
      false
    )
    expect(orphan).toMatchObject({
      executionKind: 'unavailable',
      available: false,
      canCreate: false,
      canCreateWorktree: false,
    })
  })

  it('only marks a registered SSH project available while its connection is live', () => {
    expect(projectMobileOrigin(project, { executionMode: 'ssh-workspace' }, false)).toMatchObject({
      executionKind: 'ssh_workspace',
      available: false,
    })
    expect(
      projectMobileOrigin(project, { executionMode: 'persistent-runner' }, true)
    ).toMatchObject({ executionKind: 'persistent_runner', available: true })
  })
})
