import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import simpleGit from 'simple-git'
import { afterEach, describe, expect, it } from 'vitest'
import { LocalGitMutations } from '../electron/mobile/gitMutate'
import { captureMobileGitStageEntry } from '../electron/mobile/gitSource'
import { LocalGit } from '../electron/mobile/localGit'
import { resolveWorkspaceRoot, type WorkspaceRoot } from '../electron/mobile/workspaceIdentity'

const roots: string[] = []

interface Harness {
  root: string
  git: ReturnType<typeof simpleGit>
  workspace: WorkspaceRoot
}

async function createHarness(files: Readonly<Record<string, string>>): Promise<Harness> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-mobile-git-low-level-'))
  roots.push(root)
  const git = simpleGit({ baseDir: root })
  await git.init()
  await git.addConfig('user.email', 'test@example.com')
  await git.addConfig('user.name', 'Test User')
  for (const [displayPath, value] of Object.entries(files))
    fs.writeFileSync(path.join(root, displayPath), value, 'utf8')
  await git.add(Object.keys(files))
  await git.commit('initial')
  return { root, git, workspace: await resolveWorkspaceRoot(root) }
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { force: true, recursive: true })
})

describe('mobile Git low-level mutations', () => {
  it('stages captured bytes and verified deletions without rereading the worktree', async () => {
    const { root, git, workspace } = await createHarness({
      '.gitattributes': 'tracked.txt text eol=lf\n',
      'deleted.txt': 'delete me\n',
      'tracked.txt': 'base\n',
    })
    fs.writeFileSync(path.join(root, 'tracked.txt'), 'reviewed\r\n', 'utf8')
    fs.rmSync(path.join(root, 'deleted.txt'))
    const entries = await Promise.all([
      captureMobileGitStageEntry(workspace, 'tracked.txt'),
      captureMobileGitStageEntry(workspace, 'deleted.txt'),
    ])
    expect(entries[1]?.source).toBeNull()

    let permits = 0
    const mutations = new LocalGitMutations()
    const mutation = await mutations.prepareStage(workspace, entries)
    await mutations.execute(mutation, () => {
      permits += 1
      fs.writeFileSync(path.join(root, 'tracked.txt'), 'changed-at-permit\r\n', 'utf8')
      return true
    })

    expect(permits).toBe(1)
    expect(await git.raw(['show', ':tracked.txt'])).toBe('reviewed\n')
    expect(fs.readFileSync(path.join(root, 'tracked.txt'), 'utf8')).toBe('changed-at-permit\r\n')
    const staged = await git.diff(['--cached', '--name-status'])
    expect(staged).toContain('M\ttracked.txt')
    expect(staged).toContain('D\tdeleted.txt')
  })

  it('uses literal pathspecs for bracket-magic paths on every pathspec Git operation', async () => {
    const { root, git, workspace } = await createHarness({
      '[x].txt': 'literal base\n',
      'x.txt': 'wildcard base\n',
    })
    fs.writeFileSync(path.join(root, '[x].txt'), 'literal revised\n', 'utf8')
    fs.writeFileSync(path.join(root, 'x.txt'), 'wildcard revised\n', 'utf8')
    const local = new LocalGit()

    const indexState = await local.indexState(workspace, '[x].txt')
    expect(indexState).toContain('\t[x].txt')
    expect(indexState).not.toContain('\tx.txt')
    const diff = await local.diff(workspace, 'unstaged', '[x].txt')
    expect(diff.diff).toContain('literal revised')
    expect(diff.diff).not.toContain('wildcard revised')

    await git.add(['[x].txt', 'x.txt'])
    const head = (await git.revparse(['HEAD'])).trim()
    const mutations = new LocalGitMutations()
    const mutation = await mutations.prepareUnstage(workspace, ['[x].txt'], head)
    await mutations.execute(mutation, () => true)

    expect((await git.diff(['--cached', '--name-only'])).trim()).toBe('x.txt')
    expect((await git.diff(['--name-only'])).trim()).toBe('[x].txt')
  })

  it('preserves an indexed executable mode when core.filemode is disabled', async () => {
    const { root, git, workspace } = await createHarness({ 'tracked.txt': 'base\n' })
    await git.raw(['update-index', '--chmod=+x', 'tracked.txt'])
    await git.commit('mark executable')
    await git.addConfig('core.filemode', 'false')
    fs.chmodSync(path.join(root, 'tracked.txt'), 0o644)
    fs.writeFileSync(path.join(root, 'tracked.txt'), 'reviewed\n', 'utf8')
    const entry = await captureMobileGitStageEntry(workspace, 'tracked.txt')

    const mutations = new LocalGitMutations()
    const mutation = await mutations.prepareStage(workspace, [entry])
    await mutations.execute(mutation, () => true)

    expect(await git.raw(['ls-files', '--stage', '--', 'tracked.txt'])).toMatch(/^100755\s/u)
  })

  it('does not start an index mutation when the final permit is denied', async () => {
    const { root, git, workspace } = await createHarness({ 'tracked.txt': 'base\n' })
    fs.writeFileSync(path.join(root, 'tracked.txt'), 'reviewed\n', 'utf8')
    const entry = await captureMobileGitStageEntry(workspace, 'tracked.txt')
    const mutations = new LocalGitMutations()
    const mutation = await mutations.prepareStage(workspace, [entry])

    await expect(mutations.execute(mutation, () => false)).rejects.toMatchObject({
      code: 'scope_denied',
    })
    expect((await git.diff(['--cached', '--name-only'])).trim()).toBe('')
  })
})
