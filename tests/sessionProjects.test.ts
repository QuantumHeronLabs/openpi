import { describe, expect, it } from 'vitest'
import { createRunState } from '../electron/runs/state'
import {
  enrichProjectWorkspaces,
  enrichSessionProjects,
  projectWorkspaceScopes,
} from '../electron/session/sessionProjects'
import type { SessionListItem, WorkspaceInfo } from '../src/lib/ipc'
import { runStateSchema } from '../src/lib/runs'

const session = {
  path: 'session.jsonl',
  id: 'session',
  cwd: 'C:\\worktrees\\run-one',
  workspacePath: 'C:\\worktrees\\run-one',
  workspaceName: 'run-one',
  title: 'Task: Improve archives',
  createdAt: '2026-07-29T00:00:00.000Z',
  updatedAt: '2026-07-29T00:00:00.000Z',
  messageCount: 1,
  firstMessage: 'Improve archives',
  parentSessionPath: null,
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  cost: 0,
  entryCount: 1,
  branchCount: 0,
  lastModel: '',
  active: false,
} satisfies SessionListItem

const project = {
  path: 'C:\\repo',
  displayName: 'OpenPi',
  lastOpenedAt: null,
  sessionCount: 1,
} satisfies WorkspaceInfo

function managedRun(
  sessionPath: string | null,
  paths: { repositoryRoot?: string; worktreePath?: string } = {}
) {
  const worktreePath = paths.worktreePath ?? 'C:\\worktrees\\run-one'
  const repositoryRoot = paths.repositoryRoot ?? 'C:\\repo'
  const state = createRunState({
    threadId: 'thread',
    sessionPath,
    workspacePath: worktreePath,
    text: 'Improve archives',
  })
  return runStateSchema.parse({
    ...state,
    managedTask: {
      taskId: 'run-abcdef',
      sourceThreadId: 'source',
      sourceSessionPath: 'source.jsonl',
      repositoryRoot,
      baseBranch: 'main',
      baseSha: 'abcdef1',
      branch: 'agent/run-abcdef',
      worktreePath,
      suggestedPort: 24000,
      state: 'working',
      approvedHeadSha: null,
      approvedDiffHash: null,
      mergedHeadSha: null,
      cleanupError: null,
      environmentWarnings: [],
    },
  })
}

describe('managed Run project ownership', () => {
  it('uses the repository for an exact Run session match', () => {
    const [result] = enrichSessionProjects([session], [project], [managedRun(session.path)])
    expect(result?.projectPath).toBe(project.path)
    expect(result?.projectName).toBe('OpenPi')
    expect(result?.runTaskTitle).toBe('Improve archives')
  })

  it('falls back to the managed worktree when the Run session path is unavailable', () => {
    const [result] = enrichSessionProjects([session], [project], [managedRun(null)])
    expect(result?.projectPath).toBe(project.path)
    expect(result?.runWorktreePath).toBe(session.workspacePath)
  })

  it('retains a remote canonical project when no workspace row exists', () => {
    const remoteSession = {
      ...session,
      cwd: 'ssh://host/worktrees/run-one',
      workspacePath: 'ssh://host/worktrees/run-one',
    }
    const [result] = enrichSessionProjects(
      [remoteSession],
      [],
      [
        managedRun(null, {
          repositoryRoot: 'ssh://host/repos/openpi',
          worktreePath: 'ssh://host/worktrees/run-one',
        }),
      ]
    )
    expect(result?.projectPath).toBe('ssh://host/repos/openpi')
    expect(result?.projectName).toBe('openpi')
  })

  it('resolves nested Run worktrees to the ultimate repository', () => {
    const parent = managedRun('parent.jsonl')
    const nested = managedRun('nested.jsonl', {
      repositoryRoot: 'C:\\worktrees\\run-one',
      worktreePath: 'C:\\worktrees\\nested-run',
    })
    const nestedSession = {
      ...session,
      path: 'nested.jsonl',
      cwd: 'C:\\worktrees\\nested-run',
      workspacePath: 'C:\\worktrees\\nested-run',
    }
    const [result] = enrichSessionProjects([nestedSession], [project], [parent, nested])
    expect(result?.projectPath).toBe(project.path)
    expect(result?.projectName).toBe(project.displayName)
  })

  it('collapses empty managed-worktree workspaces into their canonical project', () => {
    const runWorkspace = {
      ...project,
      path: 'C:\\worktrees\\run-one',
      displayName: 'run-one',
      sessionCount: 0,
    }
    const results = enrichProjectWorkspaces([project, runWorkspace], [managedRun(session.path)])
    expect(results).toHaveLength(1)
    expect(results[0]).toMatchObject({
      path: project.path,
      displayName: project.displayName,
    })
  })

  it('loads canonical and nested Run worktree scopes together', () => {
    const parent = managedRun('parent.jsonl')
    const nested = managedRun('nested.jsonl', {
      repositoryRoot: 'C:\\worktrees\\run-one',
      worktreePath: 'C:\\worktrees\\nested-run',
    })
    expect(projectWorkspaceScopes('C:\\worktrees\\nested-run', [parent, nested])).toEqual([
      project.path,
      'C:\\worktrees\\run-one',
      'C:\\worktrees\\nested-run',
    ])
  })
})
