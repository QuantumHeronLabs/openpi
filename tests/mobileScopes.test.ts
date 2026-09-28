import { describe, expect, it } from 'vitest'
import { orderedOptionalMobileScopes } from '../src/lib/mobile/v2Scopes'

describe('orderedOptionalMobileScopes', () => {
  it('retains the push grant when normalizing persisted editor scopes', () => {
    expect(
      orderedOptionalMobileScopes(
        new Set(['git:push', 'workspace:read', 'git:commit', 'approvals:v2'])
      )
    ).toEqual(['workspace:read', 'git:commit', 'git:push', 'approvals:v2'])
  })
})
