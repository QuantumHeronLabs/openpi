import crypto from 'node:crypto'
import type {
  GitChangedFile,
  GitFileDiff,
  GitHistoryResult,
  GitRefsResult,
  GitStatusResult,
} from '../../src/lib/ipc'
import type { RemoteConnectionManager } from './connectionManager'
import { parseRemoteWorkspace, remoteVirtualCwd } from './fileTree'

export async function remoteGitCommand(
  manager: RemoteConnectionManager,
  cwd: string,
  value: string
): Promise<string> {
  const workspace = parseRemoteWorkspace(cwd)
  if (!workspace) throw new Error('Invalid SSH workspace')
  const data = await manager.workspaceOperation(
    workspace.connectionId,
    workspace.root,
    remoteVirtualCwd(workspace.connectionId, workspace.root),
    {
      type: 'workspace_request',
      requestId: crypto.randomUUID(),
      operation: 'bash',
      command: value,
      timeout: 15,
    }
  )
  return typeof data === 'string' ? data : ''
}

export async function remoteGitStatus(
  manager: RemoteConnectionManager,
  cwd: string
): Promise<GitStatusResult | null> {
  const output = await remoteGitCommand(manager, cwd, 'git status --porcelain=v1 -z --branch')
  if (!output.startsWith('## ')) return null
  const [head, ...entries] = output.split('\0')
  const branchLine = head.slice(3).trim()
  const upstreamMatch = branchLine.match(/^([^.]+)\.\.\.([^ ]+)/)
  const branch = upstreamMatch?.[1] ?? branchLine.split(' ')[0] ?? 'HEAD'
  const upstream = upstreamMatch?.[2] ?? null
  const ahead = Number(branchLine.match(/ahead (\d+)/)?.[1] ?? 0)
  const behind = Number(branchLine.match(/behind (\d+)/)?.[1] ?? 0)
  const files = entries.flatMap<GitChangedFile>((entry) => {
    if (entry.length < 4) return []
    const code = entry.slice(0, 2)
    const status: GitChangedFile['status'] = code.includes('?')
      ? '?'
      : code.includes('A')
        ? 'A'
        : code.includes('D')
          ? 'D'
          : code.includes('R')
            ? 'R'
            : code.includes('U')
              ? 'U'
              : 'M'
    return [
      {
        path: entry.slice(3),
        status,
        staged: code[0] !== ' ' && code[0] !== '?',
        added: 0,
        removed: 0,
      },
    ]
  })
  return {
    branch,
    upstream,
    ahead,
    behind,
    isDetached: branch === 'HEAD',
    hasConflicts: files.some((file) => file.status === 'U'),
    operation: 'none',
    stashCount: 0,
    totalAdded: 0,
    totalRemoved: 0,
    files,
  }
}

export async function remoteGitDiff(
  manager: RemoteConnectionManager,
  cwd: string,
  filePath: string
): Promise<GitFileDiff | null> {
  if (!filePath || filePath.includes('\0')) throw new Error('Invalid Git path')
  const escaped = filePath.replace(/'/g, "'\\''")
  const rawPatch = await remoteGitCommand(
    manager,
    cwd,
    `git diff --no-ext-diff -- '${escaped}'; git diff --cached --no-ext-diff -- '${escaped}'`
  )
  if (!rawPatch) return null
  const added = rawPatch
    .split('\n')
    .filter((line) => line.startsWith('+') && !line.startsWith('+++')).length
  const removed = rawPatch
    .split('\n')
    .filter((line) => line.startsWith('-') && !line.startsWith('---')).length
  return {
    path: filePath,
    rawPatch,
    totalAdded: added,
    totalRemoved: removed,
    isNew: rawPatch.includes('new file mode'),
    isDeleted: rawPatch.includes('deleted file mode'),
  }
}

export async function remoteGitStagedDiff(
  manager: RemoteConnectionManager,
  cwd: string
): Promise<Record<string, GitFileDiff>> {
  return parseDiffMap(await remoteGitCommand(manager, cwd, 'git diff --cached --no-ext-diff'))
}

export async function remoteGitBranchDiff(
  manager: RemoteConnectionManager,
  cwd: string,
  baseBranch?: string
): Promise<Record<string, GitFileDiff>> {
  const base = baseBranch ? ` '${shellQuote(baseBranch)}'` : ' HEAD~1'
  return parseDiffMap(await remoteGitCommand(manager, cwd, `git diff --no-ext-diff${base}`))
}

export async function remoteGitBranchBase(
  manager: RemoteConnectionManager,
  cwd: string
): Promise<string | null> {
  const output = await remoteGitCommand(
    manager,
    cwd,
    'git rev-parse --verify --symbolic-full-name @{upstream} 2>/dev/null || git rev-parse --verify HEAD~1 2>/dev/null || true'
  )
  return output.trim() || null
}

export async function remoteGitRemoteUrl(
  manager: RemoteConnectionManager,
  cwd: string
): Promise<string | null> {
  const output = await remoteGitCommand(
    manager,
    cwd,
    'git remote get-url origin 2>/dev/null || true'
  )
  return output.trim() || null
}

export async function remoteGitCommitDiff(
  manager: RemoteConnectionManager,
  cwd: string,
  hash: string,
  filePath?: string
): Promise<GitFileDiff | null> {
  const suffix = filePath ? ` -- '${shellQuote(filePath)}'` : ''
  const rawPatch = await remoteGitCommand(
    manager,
    cwd,
    `git show --format= --no-ext-diff ${shellQuote(hash)}${suffix}`
  )
  return rawPatch ? makeDiff(filePath ?? '', rawPatch) : null
}

export async function remoteGitHistory(
  manager: RemoteConnectionManager,
  cwd: string,
  query: string,
  limit: number
): Promise<GitHistoryResult> {
  const grep = query ? ` --grep='${shellQuote(query)}'` : ''
  const output = await remoteGitCommand(
    manager,
    cwd,
    `git log -n ${Math.max(1, Math.min(limit, 200))} --date=iso-strict --format='%H%x1f%h%x1f%an%x1f%aI%x1f%s'${grep}`
  )
  return {
    commits: output
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const [hash, shortHash, author, date, subject] = line.split('\x1f')
        return {
          hash: hash ?? '',
          shortHash: shortHash ?? '',
          parentHashes: [],
          message: subject ?? '',
          date: date ?? '',
          authorName: author ?? '',
          authorEmail: '',
          refs: '',
          graph: '*',
          stats: '',
        }
      }),
    graphRows: [],
  }
}

export async function remoteGitRefs(
  manager: RemoteConnectionManager,
  cwd: string
): Promise<GitRefsResult> {
  const output = await remoteGitCommand(
    manager,
    cwd,
    "git for-each-ref --format='%(refname)\x1f%(objectname:short)\x1f%(HEAD)' refs/heads refs/remotes refs/tags"
  )
  const branches = output
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [name, hash, head] = line.split('\x1f')
      const refName = name ?? ''
      const label = refName.replace(/^refs\/(heads|remotes)\//, '')
      return {
        name: label,
        label,
        commit: hash ?? '',
        current: head === '*',
        remote: refName.startsWith('refs/remotes/'),
      }
    })
  return { branches, stashes: [] }
}

function shellQuote(value: string): string {
  return value.replace(/'/g, "'\\''")
}

function makeDiff(filePath: string, rawPatch: string): GitFileDiff {
  return {
    path: filePath,
    rawPatch,
    totalAdded: rawPatch
      .split('\n')
      .filter((line) => line.startsWith('+') && !line.startsWith('+++')).length,
    totalRemoved: rawPatch
      .split('\n')
      .filter((line) => line.startsWith('-') && !line.startsWith('---')).length,
    isNew: rawPatch.includes('new file mode'),
    isDeleted: rawPatch.includes('deleted file mode'),
  }
}

function parseDiffMap(rawPatch: string): Record<string, GitFileDiff> {
  const result: Record<string, GitFileDiff> = {}
  const chunks = rawPatch.split(/^diff --git /m).slice(1)
  for (const chunk of chunks) {
    const match = chunk.match(/^a\/([^\s]+) b\/([^\s]+)/)
    if (!match) continue
    const filePath = match[2] ?? match[1] ?? ''
    result[filePath] = makeDiff(filePath, `diff --git ${chunk}`)
  }
  return result
}
