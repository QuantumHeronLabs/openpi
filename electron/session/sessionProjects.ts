import path from 'node:path'
import type { SessionListItem, WorkspaceInfo } from '../../src/lib/ipc'
import type { RunState } from '../../src/lib/runs'

function locationKey(value: string): string {
  if (value.startsWith('ssh://')) return value
  const normalized = path.resolve(value)
  return process.platform === 'win32' ? normalized.toLocaleLowerCase() : normalized
}

function sameLocation(left: string | null, right: string): boolean {
  return left ? locationKey(left) === locationKey(right) : false
}

function runForWorktree(worktreePath: string, runs: RunState[]): RunState | undefined {
  return runs.find((run) => sameLocation(run.managedTask?.worktreePath ?? null, worktreePath))
}

function runForSession(session: SessionListItem, runs: RunState[]): RunState | undefined {
  return runs.find(
    (run) =>
      run.managedTask &&
      (sameLocation(run.sessionPath, session.path) ||
        sameLocation(run.managedTask.worktreePath, session.workspacePath) ||
        sameLocation(run.managedTask.worktreePath, session.cwd))
  )
}

function canonicalRunRoot(run: RunState, runs: RunState[]): string {
  let root = run.managedTask?.repositoryRoot ?? run.workspacePath
  const visited = new Set<string>()
  while (!visited.has(root)) {
    visited.add(root)
    const parentRoot = runForWorktree(root, runs)?.managedTask?.repositoryRoot
    if (!parentRoot || sameLocation(parentRoot, root)) break
    root = parentRoot
  }
  return root
}

function taskTitle(run: RunState): string {
  const value = run.contract.originalInput.text.replace(/\s+/g, ' ').trim()
  return value.length > 80 ? `${value.slice(0, 77)}…` : value
}

export function enrichSessionProjects(
  sessions: SessionListItem[],
  workspaces: WorkspaceInfo[],
  runs: RunState[]
): SessionListItem[] {
  return sessions.map((session) => {
    const run = runForSession(session, runs)
    const task = run?.managedTask
    const root = run ? canonicalRunRoot(run, runs) : null
    if (!run || !task || !root) {
      return {
        ...session,
        projectPath: session.workspacePath,
        projectName: session.workspaceName,
      }
    }
    const projectName =
      workspaces.find((workspace) => sameLocation(workspace.path, root))?.displayName ??
      path.basename(root) ??
      root
    return {
      ...session,
      projectPath: root,
      projectName,
      runStatus:
        run.lifecycle === 'terminal'
          ? run.reviewState === 'ready'
            ? 'review'
            : (run.terminalReason ?? 'done')
          : 'run',
      runBranch: task.branch,
      runWorktreePath: task.worktreePath,
      runTaskTitle: taskTitle(run),
    }
  })
}

export function enrichProjectWorkspaces(
  workspaces: WorkspaceInfo[],
  runs: RunState[]
): WorkspaceInfo[] {
  const canonical = new Map<string, WorkspaceInfo>()
  for (const workspace of workspaces) {
    const run = runForWorktree(workspace.path, runs)
    const canonicalPath = run ? canonicalRunRoot(run, runs) : workspace.path
    const canonicalKey = locationKey(canonicalPath)
    const existing = canonical.get(canonicalKey)
    const rootWorkspace = workspaces.find((candidate) =>
      sameLocation(candidate.path, canonicalPath)
    )
    canonical.set(canonicalKey, {
      ...(rootWorkspace ?? workspace),
      path: canonicalPath,
      displayName:
        rootWorkspace?.displayName ?? path.basename(canonicalPath.replace(/[\\/]+$/, '')),
      sessionCount: (existing?.sessionCount ?? 0) + workspace.sessionCount,
      lastOpenedAt:
        [existing?.lastOpenedAt, workspace.lastOpenedAt].filter(Boolean).sort().at(-1) ?? null,
    })
  }
  return [...canonical.values()]
}

export function projectWorkspaceScopes(projectPath: string, runs: RunState[]): string[] {
  const requestedRun = runForWorktree(projectPath, runs)
  const canonicalPath = requestedRun ? canonicalRunRoot(requestedRun, runs) : projectPath
  const scopes = new Map<string, string>([[locationKey(canonicalPath), canonicalPath]])
  for (const run of runs) {
    const worktreePath = run.managedTask?.worktreePath
    if (worktreePath && sameLocation(canonicalRunRoot(run, runs), canonicalPath)) {
      scopes.set(locationKey(worktreePath), worktreePath)
    }
  }
  return [...scopes.values()]
}
