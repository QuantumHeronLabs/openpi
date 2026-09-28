import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import simpleGit from 'simple-git'
import type { RunGitReceipt } from '../../src/lib/runs'
import { getGitStatus } from '../git/gitDiffStatus'
import { withGitMutationLock } from '../git/gitLock'
import { commitFiles } from '../git/gitMutations'

export interface ManagedWorktree {
  repositoryRoot: string
  baseBranch: string
  baseSha: string
  taskId: string
  branch: string
  worktreePath: string
  suggestedPort: number
  environmentWarnings: string[]
}

export interface CreateManagedWorktreeOptions {
  workspacePath: string
  worktreeRoot?: string | null
}

interface RepositorySnapshot {
  root: string
  branch: string
  headSha: string
}

const ENVIRONMENT_FILES = ['.env', '.env.local', '.env.development', '.env.test'] as const

export async function createManagedWorktree(
  options: CreateManagedWorktreeOptions
): Promise<ManagedWorktree> {
  const repository = await inspectRepository(options.workspacePath)
  const taskId = createTaskId()
  const branch = `agent/${taskId}`
  const worktreePath = managedWorktreePath(repository.root, taskId, options.worktreeRoot)
  const suggestedPort = await findFreePort()

  if (fs.existsSync(worktreePath))
    throw new Error(`Managed worktree path already exists: ${worktreePath}`)
  await withGitMutationLock(repository.root, async () => {
    const git = simpleGit({ baseDir: repository.root })
    const existing = await git.branch(['--list', branch])
    if (existing.all.includes(branch))
      throw new Error(`Managed task branch already exists: ${branch}`)
    fs.mkdirSync(path.dirname(worktreePath), { recursive: true })
    await git.raw(['worktree', 'add', '-b', branch, worktreePath, repository.headSha])
  })

  return {
    repositoryRoot: repository.root,
    baseBranch: repository.branch,
    baseSha: repository.headSha,
    taskId,
    branch,
    worktreePath,
    suggestedPort,
    environmentWarnings: missingEnvironmentFiles(repository.root, worktreePath),
  }
}

export async function readGitReceipt(
  worktreePath: string,
  baseSha: string
): Promise<RunGitReceipt> {
  const git = simpleGit({ baseDir: worktreePath })
  const [status, headSha, commits, diff] = await Promise.all([
    getGitStatus(worktreePath),
    git.revparse(['HEAD']).catch(() => null),
    git.raw(['rev-list', '--count', `${baseSha}..HEAD`]).catch(() => '0'),
    git.raw(['diff', '--binary', `${baseSha}..HEAD`]).catch(() => ''),
  ])
  return {
    headSha: headSha?.trim() || null,
    diffHash: diff ? createHash('sha256').update(diff).digest('hex') : null,
    dirtyFiles: status.files.map((file) => file.path),
    stagedFiles: status.files.filter((file) => file.staged).map((file) => file.path),
    commitsAhead: Number.parseInt(commits.trim(), 10) || 0,
    operation: status.operation,
    refreshedAt: new Date().toISOString(),
  }
}

export async function commitManagedWorktree(
  task: ManagedWorktree,
  message: string
): Promise<RunGitReceipt> {
  const status = await getGitStatus(task.worktreePath)
  if (status.operation !== 'none')
    throw new Error('Finish the active Git operation before committing.')
  const paths = status.files.map((file) => file.path)
  if (!paths.length) throw new Error('The task worktree has no uncommitted changes.')
  await commitFiles(task.worktreePath, paths, message)
  return readGitReceipt(task.worktreePath, task.baseSha)
}

export async function mergeManagedWorktree(task: ManagedWorktree): Promise<string> {
  const rootStatus = await getGitStatus(task.repositoryRoot)
  if (rootStatus.branch !== task.baseBranch || rootStatus.isDetached) {
    throw new Error(`Switch to ${task.baseBranch} before merging this task.`)
  }
  if (rootStatus.files.length || rootStatus.operation !== 'none') {
    throw new Error('Repository root must be clean with no Git operation before merging.')
  }
  return withGitMutationLock(task.repositoryRoot, async () => {
    const git = simpleGit({ baseDir: task.repositoryRoot })
    const current = await git.status()
    if (current.current !== task.baseBranch || current.detached || current.files.length) {
      throw new Error('Repository root must be clean with no Git operation before merging.')
    }
    const taskReceipt = await readGitReceipt(task.worktreePath, task.baseSha)
    if (taskReceipt.dirtyFiles.length || taskReceipt.operation !== 'none') {
      throw new Error('Task worktree must be clean with no Git operation before merging.')
    }
    await git.raw(['merge', '--ff-only', task.branch])
    return (await git.revparse(['HEAD'])).trim()
  })
}

export async function cleanupManagedWorktree(task: ManagedWorktree): Promise<void> {
  const expectedRoot = path.resolve(task.repositoryRoot)
  const expectedPath = path.resolve(task.worktreePath)
  if (expectedPath === expectedRoot) throw new Error('Refusing to remove the repository root.')
  await withGitMutationLock(expectedRoot, async () => {
    const receipt = await readGitReceipt(expectedPath, task.baseSha)
    if (receipt.dirtyFiles.length) throw new Error('Task worktree has uncommitted changes.')
    const git = simpleGit({ baseDir: expectedRoot })
    const worktrees = await git.raw(['worktree', 'list', '--porcelain'])
    const registered = worktrees.split('\n').some((line) => {
      if (!line.startsWith('worktree ')) return false
      return path.resolve(line.slice('worktree '.length).trim()) === expectedPath
    })
    if (!registered) throw new Error('Managed worktree is not registered by this repository.')
    const taskBranch = (
      await simpleGit({ baseDir: expectedPath }).revparse(['--abbrev-ref', 'HEAD'])
    ).trim()
    if (taskBranch !== task.branch)
      throw new Error('Managed worktree branch no longer matches this task.')
    await git.raw(['worktree', 'remove', expectedPath])
    await git.raw(['branch', '-d', task.branch])
  })
}

function createTaskId(): string {
  return `run-${randomBytes(5)
    .toString('hex')
    .slice(0, 10)
    .replace(/[0-9]/g, (digit) => String.fromCharCode(97 + Number(digit)))}`
}

function managedWorktreePath(
  repositoryRoot: string,
  taskId: string,
  configuredRoot?: string | null
): string {
  const root = configuredRoot?.trim() || path.join(path.dirname(repositoryRoot), 'worktrees')
  if (!path.isAbsolute(root)) throw new Error('Managed worktree root must be an absolute path.')
  return path.join(root, path.basename(repositoryRoot), taskId)
}

async function inspectRepository(workspacePath: string): Promise<RepositorySnapshot> {
  const git = simpleGit({ baseDir: workspacePath })
  try {
    const [root, branch, headSha] = await Promise.all([
      git.revparse(['--show-toplevel']),
      git.revparse(['--abbrev-ref', 'HEAD']),
      git.revparse(['HEAD']),
    ])
    if (branch.trim() === 'HEAD') throw new Error('Detached HEAD cannot start an isolated Run.')
    return { root: path.resolve(root.trim()), branch: branch.trim(), headSha: headSha.trim() }
  } catch (error) {
    throw new Error(
      error instanceof Error && error.message.includes('Detached')
        ? error.message
        : 'Isolated Runs require a local Git repository on a branch.'
    )
  }
}

function missingEnvironmentFiles(repositoryRoot: string, worktreePath: string): string[] {
  return ENVIRONMENT_FILES.filter(
    (name) =>
      fs.existsSync(path.join(repositoryRoot, name)) &&
      !fs.existsSync(path.join(worktreePath, name))
  )
}

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close((error) => (error ? reject(error) : resolve(port)))
    })
  })
}
