export interface NavigatorExpandedState {
  [projectPath: string]: boolean
}

export function isProjectExpanded(
  state: NavigatorExpandedState,
  projectPath: string,
  containsActiveSession: boolean,
  hasQuery: boolean
): boolean {
  if (hasQuery) return true
  return state[projectPath] ?? containsActiveSession
}

export function toggleProjectExpanded(
  state: NavigatorExpandedState,
  projectPath: string,
  containsActiveSession: boolean
): NavigatorExpandedState {
  return {
    ...state,
    [projectPath]: !isProjectExpanded(state, projectPath, containsActiveSession, false),
  }
}

export function expandProject(
  state: NavigatorExpandedState,
  projectPath: string
): NavigatorExpandedState {
  if (state[projectPath] === true) return state
  return { ...state, [projectPath]: true }
}

export function pruneExpandedState(
  state: NavigatorExpandedState,
  projectPaths: ReadonlySet<string>
): NavigatorExpandedState {
  const next: NavigatorExpandedState = {}
  for (const [path, expanded] of Object.entries(state)) {
    if (projectPaths.has(path)) next[path] = expanded
  }
  return next
}
