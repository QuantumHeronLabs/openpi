import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  cleanupManagedWorktree,
  createManagedWorktree,
  mergeManagedWorktree,
  readGitReceipt,
} from '../electron/runs/worktree'

const directories: string[] = []

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim()
}

function repository(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-managed-worktree-'))
  directories.push(root)
  git(root, ['init', '-b', 'main'])
  git(root, ['config', 'user.email', 'tests@openpi.local'])
  git(root, ['config', 'user.name', 'OpenPi tests'])
  fs.writeFileSync(path.join(root, 'README.md'), 'base\n')
  git(root, ['add', 'README.md'])
  git(root, ['commit', '-m', 'base'])
  return root
}

afterEach(() => {
  for (const directory of directories.splice(0))
    fs.rmSync(directory, { recursive: true, force: true })
})

describe('managed worktrees', () => {
  it('creates a unique task branch from the captured base and keeps root changes isolated', async () => {
    const root = repository()
    fs.writeFileSync(path.join(root, 'root-only.txt'), 'dirty\n')

    const task = await createManagedWorktree({ workspacePath: root })

    expect(task.branch).toMatch(/^agent\/run-[a-z0-9]{6,16}$/)
    expect(task.worktreePath).toContain(path.join('worktrees', path.basename(root), task.taskId))
    expect(git(task.worktreePath, ['rev-parse', '--abbrev-ref', 'HEAD'])).toBe(task.branch)
    expect(fs.existsSync(path.join(task.worktreePath, 'root-only.txt'))).toBe(false)
    expect(task.environmentWarnings).toEqual([])
  })

  it('requires a clean committed task before fast-forward merge and cleanup', async () => {
    const root = repository()
    const task = await createManagedWorktree({ workspacePath: root })
    fs.writeFileSync(path.join(task.worktreePath, 'feature.txt'), 'done\n')
    git(task.worktreePath, ['add', 'feature.txt'])
    git(task.worktreePath, ['commit', '-m', 'task change'])

    const receipt = await readGitReceipt(task.worktreePath, task.baseSha)
    expect(receipt.commitsAhead).toBe(1)
    expect(receipt.dirtyFiles).toEqual([])

    const merged = await mergeManagedWorktree(task)
    expect(merged).toMatch(/^[0-9a-f]{40}$/)
    expect(fs.existsSync(path.join(root, 'feature.txt'))).toBe(true)

    await cleanupManagedWorktree(task)
    expect(fs.existsSync(task.worktreePath)).toBe(false)
    expect(git(root, ['branch', '--list', task.branch])).toBe('')
  })

  it('preserves a dirty worktree by refusing cleanup', async () => {
    const root = repository()
    const task = await createManagedWorktree({ workspacePath: root })
    fs.writeFileSync(path.join(task.worktreePath, 'uncommitted.txt'), 'keep\n')

    await expect(cleanupManagedWorktree(task)).rejects.toThrow('uncommitted changes')
    expect(fs.existsSync(task.worktreePath)).toBe(true)
  })

  it('rejects a relative configured worktree root', async () => {
    const root = repository()
    await expect(
      createManagedWorktree({ workspacePath: root, worktreeRoot: 'relative-worktrees' })
    ).rejects.toThrow('absolute path')
  })
})
