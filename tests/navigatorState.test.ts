import { describe, expect, it } from 'vitest'
import {
  expandProject,
  isProjectExpanded,
  pruneExpandedState,
  toggleProjectExpanded,
} from '../src/lib/navigatorState'

describe('navigator expansion state', () => {
  it('allows an active project to be explicitly collapsed', () => {
    const collapsed = toggleProjectExpanded({}, 'C:/repo', true)

    expect(collapsed).toEqual({ 'C:/repo': false })
    expect(isProjectExpanded(collapsed, 'C:/repo', true, false)).toBe(false)
  })

  it('expands a selected project without changing other saved choices', () => {
    const state = { 'C:/one': false }

    expect(expandProject(state, 'C:/two')).toEqual({ 'C:/one': false, 'C:/two': true })
  })

  it('temporarily expands during search without changing saved state', () => {
    const state = { 'C:/repo': false }

    expect(isProjectExpanded(state, 'C:/repo', false, true)).toBe(true)
    expect(state).toEqual({ 'C:/repo': false })
  })

  it('prunes projects that no longer exist', () => {
    expect(
      pruneExpandedState({ 'C:/keep': true, 'C:/stale': false }, new Set(['C:/keep']))
    ).toEqual({ 'C:/keep': true })
  })
})
