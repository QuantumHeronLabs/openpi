import { describe, expect, it } from 'vitest'
import { resolveMobileThreadActions } from '../electron/mobile/threadActions'

const base = {
  archived: false,
  busy: false,
  canManage: true,
  canPrompt: true,
  canSideCreate: true,
  live: false,
  local: true,
  pinned: false,
  reviewAvailable: true,
  scopes: new Set(['threads:manage', 'threads:side', 'review:read']),
}

describe('mobile thread action policy', () => {
  it('advertises the complete local ready-row action set', () => {
    expect(resolveMobileThreadActions(base)).toEqual([
      'rename',
      'pin',
      'archive',
      'compact',
      'fork',
      'side_create',
      'review',
    ])
  })

  it('advertises restore and unpin for archived rows without mutation actions', () => {
    expect(
      resolveMobileThreadActions({
        ...base,
        archived: true,
        pinned: true,
      })
    ).toEqual(['rename', 'unpin', 'restore', 'review'])
  })

  it('omits archive for live chats and busy-only actions', () => {
    expect(resolveMobileThreadActions({ ...base, live: true, busy: true })).toEqual([
      'rename',
      'pin',
      'review',
    ])
  })

  it('keeps side and fork local and scope-gated', () => {
    expect(
      resolveMobileThreadActions({
        ...base,
        local: false,
        scopes: new Set(['threads:manage', 'review:read']),
      })
    ).toEqual(['rename', 'pin', 'archive', 'compact', 'review'])
  })
})
