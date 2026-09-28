import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import simpleGit from 'simple-git'
import { afterEach, describe, expect, it } from 'vitest'
import { withGitMutationLock } from '../electron/git/gitLock'
import { LocalMobileGitCommitExecutor } from '../electron/mobile/gitCommitExec'
import { createMobileGitRefContext, removeMobileGitRefContext } from '../electron/mobile/gitHead'
import { resolveWorkspaceRoot, type WorkspaceRoot } from '../electron/mobile/workspaceIdentity'

const roots: string[] = []

interface Harness {
  root: string
  git: ReturnType<typeof simpleGit>
  workspace: WorkspaceRoot
}

async function createHarness(
  files: Readonly<Record<string, string>>,
  initialCommit = true
): Promise<Harness> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mobile-git-commit-'))
  roots.push(root)
  const git = simpleGit({ baseDir: root })
  await git.init()
  await git.addConfig('user.email', 'test@example.com')
  await git.addConfig('user.name', 'Test User')
  for (const [displayPath, value] of Object.entries(files))
    fs.writeFileSync(path.join(root, displayPath), value, 'utf8')
  await git.add(Object.keys(files))
  if (initialCommit) await git.commit('initial')
  return { root, git, workspace: await resolveWorkspaceRoot(root) }
}

function locked<T>(workspace: WorkspaceRoot, work: () => Promise<T>): Promise<T> {
  return withGitMutationLock(workspace.canonicalPath, work)
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { force: true, recursive: true })
})

describe('mobile Git fixed commit executor', () => {
  it('commits exactly the captured staged tree and leaves unstaged work untouched', async () => {
    const { root, git, workspace } = await createHarness({
      'second.txt': 'second base\n',
      'tracked.txt': 'base\n',
    })
    const executor = new LocalMobileGitCommitExecutor()
    const oldHead = (await git.revparse(['HEAD'])).trim()
    fs.writeFileSync(path.join(root, 'tracked.txt'), 'staged\n', 'utf8')
    fs.writeFileSync(path.join(root, 'second.txt'), 'unstaged\n', 'utf8')
    await git.add('tracked.txt')

    const expectation = await locked(workspace, () => executor.capture(workspace))
    const result = await locked(workspace, () =>
      executor.execute({
        ...expectation,
        root: workspace,
        message: 'Commit reviewed file',
        finalPermit: () => true,
      })
    )

    expect(result.commitId).not.toBe(oldHead)
    expect(result.tree).toBe(expectation.expectedIndexTree)
    expect((await git.raw(['rev-list', '--parents', '-n', '1', 'HEAD'])).trim().split(' ')).toEqual(
      [result.commitId, oldHead]
    )
    expect(await git.raw(['show', 'HEAD:tracked.txt'])).toBe('staged\n')
    expect(await git.raw(['show', 'HEAD:second.txt'])).toBe('second base\n')
    expect(fs.readFileSync(path.join(root, 'second.txt'), 'utf8')).toBe('unstaged\n')
  })

  it('rejects a changed reviewed index tree before the final permit', async () => {
    const { root, git, workspace } = await createHarness({
      'second.txt': 'second base\n',
      'tracked.txt': 'base\n',
    })
    const executor = new LocalMobileGitCommitExecutor()
    fs.writeFileSync(path.join(root, 'tracked.txt'), 'reviewed\n', 'utf8')
    await git.add('tracked.txt')
    const expectation = await locked(workspace, () => executor.capture(workspace))
    const oldHead = (await git.revparse(['HEAD'])).trim()
    fs.writeFileSync(path.join(root, 'second.txt'), 'changed after review\n', 'utf8')
    await git.add('second.txt')
    let permits = 0

    await expect(
      locked(workspace, () =>
        executor.execute({
          ...expectation,
          root: workspace,
          message: 'Must not commit',
          finalPermit: () => {
            permits += 1
            return true
          },
        })
      )
    ).rejects.toMatchObject({ code: 'stale_git' })

    expect(permits).toBe(0)
    expect((await git.revparse(['HEAD'])).trim()).toBe(oldHead)
  })

  it('does not start a commit when the synchronous final permit is denied', async () => {
    const { root, git, workspace } = await createHarness({ 'tracked.txt': 'base\n' })
    const executor = new LocalMobileGitCommitExecutor()
    fs.writeFileSync(path.join(root, 'tracked.txt'), 'reviewed\n', 'utf8')
    await git.add('tracked.txt')
    const expectation = await locked(workspace, () => executor.capture(workspace))
    const oldHead = (await git.revparse(['HEAD'])).trim()

    await expect(
      locked(workspace, () =>
        executor.execute({
          ...expectation,
          root: workspace,
          message: 'Denied commit',
          finalPermit: () => false,
        })
      )
    ).rejects.toMatchObject({ code: 'scope_denied' })

    expect((await git.revparse(['HEAD'])).trim()).toBe(oldHead)
  })

  it('does not execute repository hooks or configured signing', async () => {
    const { root, git, workspace } = await createHarness({ 'tracked.txt': 'base\n' })
    const executor = new LocalMobileGitCommitExecutor()
    for (const hook of ['commit-msg', 'prepare-commit-msg']) {
      const hookPath = path.join(root, '.git', 'hooks', hook)
      fs.writeFileSync(hookPath, '#!/bin/sh\nexit 1\n', 'utf8')
      fs.chmodSync(hookPath, 0o755)
    }
    const referenceTransactionSentinel = path.join(root, 'reference-transaction-ran.txt')
    const referenceTransactionHook = path.join(root, '.git', 'hooks', 'reference-transaction')
    fs.writeFileSync(
      referenceTransactionHook,
      [
        '#!/bin/sh',
        `printf 'ran\\n' > '${referenceTransactionSentinel.replaceAll('\\', '/')}'`,
        'exit 1',
      ].join('\n'),
      'utf8'
    )
    fs.chmodSync(referenceTransactionHook, 0o755)
    await git.addConfig('commit.gpgSign', 'true')
    fs.writeFileSync(path.join(root, 'tracked.txt'), 'reviewed\n', 'utf8')
    await git.add('tracked.txt')
    const expectation = await locked(workspace, () => executor.capture(workspace))

    await locked(workspace, () =>
      executor.execute({
        ...expectation,
        root: workspace,
        message: 'No hook or signature',
        finalPermit: () => true,
      })
    )

    expect(await git.raw(['show', 'HEAD:tracked.txt'])).toBe('reviewed\n')
    expect(fs.existsSync(referenceTransactionSentinel)).toBe(false)
  })

  it('commits the captured tree when a final-permit actor changes the live index', async () => {
    const { root, git, workspace } = await createHarness({
      'second.txt': 'second base\n',
      'tracked.txt': 'base\n',
    })
    const executor = new LocalMobileGitCommitExecutor()
    fs.writeFileSync(path.join(root, 'tracked.txt'), 'reviewed\n', 'utf8')
    fs.writeFileSync(path.join(root, 'second.txt'), 'concurrent index change\n', 'utf8')
    await git.add('tracked.txt')
    const expectation = await locked(workspace, () => executor.capture(workspace))
    const oldHead = (await git.revparse(['HEAD'])).trim()

    const result = await locked(workspace, () =>
      executor.execute({
        ...expectation,
        root: workspace,
        message: 'Only the reviewed tree commits',
        finalPermit: () => {
          execFileSync('git', ['add', 'second.txt'], { cwd: root, stdio: 'ignore' })
          return true
        },
      })
    )

    expect(result.tree).toBe(expectation.expectedIndexTree)
    expect((await git.revparse(['HEAD'])).trim()).not.toBe(oldHead)
    expect(await git.raw(['show', 'HEAD:tracked.txt'])).toBe('reviewed\n')
    expect(await git.raw(['show', 'HEAD:second.txt'])).toBe('second base\n')
    expect((await git.diff(['--cached', '--name-only'])).trim()).toBe('second.txt')
  })

  it('refuses to move a branch advanced after the fixed tree was captured', async () => {
    const { root, git, workspace } = await createHarness({
      'second.txt': 'second base\n',
      'tracked.txt': 'base\n',
    })
    const executor = new LocalMobileGitCommitExecutor()
    fs.writeFileSync(path.join(root, 'tracked.txt'), 'reviewed\n', 'utf8')
    await git.add('tracked.txt')
    const expectation = await locked(workspace, () => executor.capture(workspace))
    const oldHead = (await git.revparse(['HEAD'])).trim()
    const externalContext = await createMobileGitRefContext(workspace, expectation.expectedHead)

    try {
      await expect(
        locked(workspace, () =>
          executor.execute({
            ...expectation,
            root: workspace,
            message: 'Must lose the ref race',
            finalPermit: () => {
              const externalCommit = execFileSync(
                'git',
                ['commit-tree', expectation.expectedIndexTree, '-p', oldHead, '-m', 'External'],
                { cwd: root, env: { ...process.env, GIT_DIR: externalContext }, encoding: 'utf8' }
              ).trim()
              execFileSync(
                'git',
                ['update-ref', expectation.expectedRef, externalCommit, oldHead],
                { cwd: root, env: { ...process.env, GIT_DIR: externalContext }, stdio: 'ignore' }
              )
              return true
            },
          })
        )
      ).rejects.toMatchObject({ code: 'stale_git' })
    } finally {
      await removeMobileGitRefContext(externalContext)
    }

    expect((await git.revparse(['HEAD'])).trim()).not.toBe(oldHead)
    expect(await git.raw(['show', 'HEAD:tracked.txt'])).toBe('reviewed\n')
  })

  it('prevents a same-head sibling checkout from redirecting the reviewed branch update', async () => {
    const { root, git, workspace } = await createHarness({ 'tracked.txt': 'base\n' })
    const executor = new LocalMobileGitCommitExecutor()
    const branch = (await git.raw(['branch', '--show-current'])).trim()
    await git.branch(['sibling'])
    const siblingHead = (await git.revparse(['sibling'])).trim()
    fs.writeFileSync(path.join(root, 'tracked.txt'), 'reviewed\n', 'utf8')
    await git.add('tracked.txt')
    const expectation = await locked(workspace, () => executor.capture(workspace))
    let checkoutStatus: number | null = null

    const result = await locked(workspace, () =>
      executor.execute({
        ...expectation,
        root: workspace,
        message: 'Keep the selected branch bound',
        finalPermit: () => {
          checkoutStatus = spawnSync('git', ['checkout', 'sibling'], {
            cwd: root,
            stdio: 'ignore',
            windowsHide: true,
          }).status
          return true
        },
      })
    )

    expect(checkoutStatus).not.toBe(0)
    expect((await git.raw(['branch', '--show-current'])).trim()).toBe(branch)
    expect((await git.revparse(['HEAD'])).trim()).toBe(result.commitId)
    expect((await git.revparse(['sibling'])).trim()).toBe(siblingHead)
  })

  it('creates an initial commit only when its captured unborn index tree is unchanged', async () => {
    const { git, workspace } = await createHarness({ 'tracked.txt': 'initial\n' }, false)
    const executor = new LocalMobileGitCommitExecutor()
    const expectation = await locked(workspace, () => executor.capture(workspace))
    expect(expectation.expectedHead).toBe('unborn')

    const result = await locked(workspace, () =>
      executor.execute({
        ...expectation,
        root: workspace,
        message: 'Initial reviewed commit',
        finalPermit: () => true,
      })
    )

    expect((await git.revparse(['HEAD'])).trim()).toBe(result.commitId)
    expect((await git.raw(['rev-list', '--parents', '-n', '1', 'HEAD'])).trim()).toBe(
      result.commitId
    )
  })
})
