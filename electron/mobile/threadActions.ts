import type { MobileThreadAction } from '../../src/lib/mobile/v2'

export interface MobileThreadActionFacts {
  archived: boolean
  busy: boolean
  canManage: boolean
  canPrompt: boolean
  canSideCreate: boolean
  live: boolean
  local: boolean
  pinned: boolean
  reviewAvailable: boolean
  scopes: ReadonlySet<string>
}

export function resolveMobileThreadActions(facts: MobileThreadActionFacts): MobileThreadAction[] {
  const actions: MobileThreadAction[] = []
  const canManage = facts.canManage && facts.scopes.has('threads:manage')

  if (canManage) {
    actions.push('rename', facts.pinned ? 'unpin' : 'pin')
    if (facts.archived) actions.push('restore')
    else if (!facts.live) actions.push('archive')
  }

  if (!facts.archived && !facts.busy && canManage && facts.canPrompt) {
    actions.push('compact')
    if (facts.local) actions.push('fork')
  }
  if (!facts.archived && !facts.busy && facts.canSideCreate && facts.local) {
    if (facts.scopes.has('threads:side')) actions.push('side_create')
  }
  if (facts.reviewAvailable && facts.scopes.has('review:read')) actions.push('review')
  return actions
}
