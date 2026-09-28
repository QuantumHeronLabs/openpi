import { randomBytes } from 'node:crypto'
import type {
  MobileGitArea,
  MobileGitCapability,
  MobileGitDiff,
  MobileGitStatusPage,
  MobileV2RequestPayload,
} from '../../src/lib/mobile/v2'
import { withGitLock } from '../git/gitLock'
import type { MobileApprovalV2Broker } from './approvalBroker'
import type { MobileClientFeature } from './clientFeatures'
import { MobileGitAuthority } from './gitAuthority'
import { type MobileGitCommitRecovery, MobileGitCommits } from './gitCommit'
import type { MobileGitCommitRegistry } from './gitCommitStore'
import { assertSafeGitDiff, untrackedGitDiff } from './gitDiff'
import { GitReadError } from './gitErrors'
import { MemoryGitMutationStore, type MobileGitMutationRegistry } from './gitMutationStore'
import { type MobileGitMutationRecovery, MobileGitMutations } from './gitMutations'
import { boundedMobileUntrackedDiff, projectMobileGitChange } from './gitProjection'
import { MobileGitPushes, type MobileGitPushRecovery } from './gitPush'
import type { MobileGitPushRegistry } from './gitPushStore'
import {
  type GitSnapshot,
  isLocalGitProject,
  MobileGitSnapshots,
  mobileGitRootKey,
} from './gitSnapshot'
import { MobileGitStore } from './gitStore'
import { LocalGit } from './localGit'
import type { MobileDevice, MobileProjectRef } from './store'
import { resolveWorkspaceRoot, type WorkspaceRoot } from './workspaceIdentity'

type GitPayload = Extract<MobileV2RequestPayload, { op: `git.${string}` }>

export type MobileGitRequiredScope = 'git:read' | 'git:stage' | 'git:commit' | 'git:push'

export interface PreparedGitProject {
  project: MobileProjectRef
  root: WorkspaceRoot
  rootKey: string
}

export interface MobileGitReadsDeps {
  getProjects: () => MobileProjectRef[]
  getDevice: (deviceId: string) => MobileDevice | null
  isWorkspaceTrusted: (workspacePath: string) => boolean
  mutations?: MobileGitMutationRegistry
  commits?: MobileGitCommitRegistry
  pushes?: MobileGitPushRegistry
  getApprovalBroker?: () => MobileApprovalV2Broker | null
}

/** Main-owned, local-only Git review and exact-ID index authority; no Desktop-selection authority. */
export class MobileGitReads {
  private readonly local = new LocalGit()
  private readonly store = new MobileGitStore()
  private readonly revisionKey = randomBytes(32)
  private readonly snapshots = new MobileGitSnapshots(this.local, this.revisionKey)
  private readonly mutationRegistry: MobileGitMutationRegistry
  private readonly mutations: MobileGitMutations
  private readonly commits: MobileGitCommits | null
  private readonly pushes: MobileGitPushes | null
  private readonly mutationAuthority: MobileGitAuthority

  constructor(private readonly deps: MobileGitReadsDeps) {
    this.mutationRegistry = deps.mutations ?? new MemoryGitMutationStore()
    this.mutationAuthority = new MobileGitAuthority(deps.getDevice)
    this.mutations = new MobileGitMutations({
      capturePermit: this.mutationAuthority.captureMutationPermit.bind(this.mutationAuthority),
      permitAllows: this.mutationAuthority.permitAllows.bind(this.mutationAuthority),
      prepare: this.prepare.bind(this),
      prepareForLock: this.prepareForLock.bind(this),
      snapshots: this.snapshots,
      store: this.store,
      registry: this.mutationRegistry,
    })
    this.commits = deps.commits
      ? new MobileGitCommits({
          getDevice: deps.getDevice,
          getApprovalBroker: deps.getApprovalBroker ?? (() => null),
          prepare: this.prepare.bind(this),
          prepareForLock: this.prepareForLock.bind(this),
          snapshots: this.snapshots,
          store: this.store,
          receipts: deps.commits,
        })
      : null
    this.pushes = deps.pushes
      ? new MobileGitPushes({
          getDevice: deps.getDevice,
          getApprovalBroker: deps.getApprovalBroker ?? (() => null),
          prepare: this.prepare.bind(this),
          prepareForLock: this.prepareForLock.bind(this),
          snapshotStatusRevision: async (root) => (await this.snapshots.read(root)).statusRevision,
          receipts: deps.pushes,
        })
      : null
  }

  async capabilities(
    device: MobileDevice,
    projects: readonly MobileProjectRef[],
    clientFeatures: readonly MobileClientFeature[] = []
  ): Promise<Map<string, MobileGitCapability[]>> {
    const result = new Map<string, MobileGitCapability[]>()
    const current = this.deps.getDevice(device.deviceId)
    const commitAvailable = Boolean(this.commits && this.deps.getApprovalBroker?.())
    const pushAvailable = Boolean(this.pushes && this.deps.getApprovalBroker?.())
    if (!current || current.revoked || !current.scopes.includes('git:read')) return result
    await Promise.all(
      projects.map(async (project) => {
        if (
          !isLocalGitProject(project) ||
          project.available === false ||
          !this.deps.isWorkspaceTrusted(project.workspacePath)
        )
          return
        try {
          const root = await this.workspaceRoot(project)
          await this.local.verify(root)
          result.set(project.projectId, [
            'status',
            'diff',
            ...(current.scopes.includes('git:stage') && clientFeatures.includes('git_stage_v1')
              ? (['stage', 'unstage'] as const)
              : []),
            ...(commitAvailable &&
            current.scopes.includes('git:commit') &&
            current.scopes.includes('approvals:v2') &&
            clientFeatures.includes('git_commit_v1')
              ? (['commit'] as const)
              : []),
            ...(pushAvailable &&
            current.scopes.includes('git:push') &&
            current.scopes.includes('approvals:v2') &&
            clientFeatures.includes('git_push_v1')
              ? (['push'] as const)
              : []),
          ])
        } catch {
          // A capability is omitted unless the current canonical root is a safe Git repository.
        }
      })
    )
    return result
  }

  clearDevice(deviceId: string): void {
    this.mutationAuthority.clearDevice(deviceId)
    this.store.clearDevice(deviceId)
    this.mutationRegistry.clearDevice(deviceId)
    this.commits?.clearDevice(deviceId)
    this.pushes?.clearDevice(deviceId)
  }

  async dispatch(
    device: MobileDevice,
    payload: GitPayload,
    requestId?: string,
    clientFeatures: readonly MobileClientFeature[] = []
  ): Promise<unknown> {
    switch (payload.op) {
      case 'git.status':
        return this.status(device, payload)
      case 'git.diff':
        return this.diff(device, payload)
      case 'git.stage':
      case 'git.unstage':
        return this.mutations.dispatch(device, payload, requestId, clientFeatures)
      case 'git.commit.preview':
      case 'git.commit':
      case 'git.commit.receipt':
        if (!this.commits) throw new GitReadError('scope_denied')
        return this.commits.dispatch(device, payload, requestId, clientFeatures)
      case 'git.push':
      case 'git.push.receipt':
        if (!this.pushes) throw new GitReadError('scope_denied')
        return this.pushes.dispatch(device, payload, requestId, clientFeatures)
      default: {
        const _exhaustive: never = payload
        return _exhaustive
      }
    }
  }

  recoverMutation(
    device: MobileDevice,
    payload: Extract<GitPayload, { op: 'git.stage' | 'git.unstage' | 'git.commit' | 'git.push' }>,
    requestId: string,
    clientFeatures: readonly MobileClientFeature[]
  ): Promise<MobileGitMutationRecovery | MobileGitCommitRecovery | MobileGitPushRecovery> {
    if (payload.op === 'git.commit')
      return (
        this.commits?.recover(device, payload, requestId, clientFeatures) ??
        Promise.resolve({ kind: 'unknown' })
      )
    if (payload.op === 'git.push')
      return (
        this.pushes?.recover(device, payload, requestId, clientFeatures) ??
        Promise.resolve({ kind: 'unknown' })
      )
    return this.mutations.recover(device, payload, requestId, clientFeatures)
  }

  private async status(
    device: MobileDevice,
    payload: Extract<GitPayload, { op: 'git.status' }>
  ): Promise<MobileGitStatusPage> {
    const initial = await this.prepare(device, payload.projectId)
    return withGitLock(initial.root.canonicalPath, async () => {
      const prepared = await this.prepareForLock(device, payload.projectId, initial)
      const snapshot = await this.snapshots.read(prepared.root)
      if (
        payload.expectedStatusRevision &&
        payload.expectedStatusRevision !== snapshot.statusRevision
      )
        throw new GitReadError('stale_git')
      if (payload.cursor && !payload.expectedStatusRevision) throw new GitReadError('stale_git')
      await this.prepareForLock(device, payload.projectId, prepared)
      const page = payload.cursor
        ? this.store.takeCursor(payload.cursor, {
            deviceId: device.deviceId,
            projectId: prepared.project.projectId,
            rootKey: prepared.rootKey,
            area: payload.area,
            statusRevision: snapshot.statusRevision,
          })
        : this.firstPage(device, prepared, snapshot, payload.area)
      const items = page.changeIds.map((changeId) => {
        const change = this.store.requireChange(changeId, {
          deviceId: device.deviceId,
          projectId: prepared.project.projectId,
          rootKey: prepared.rootKey,
          statusRevision: snapshot.statusRevision,
        })
        return projectMobileGitChange(change)
      })
      return {
        branch: snapshot.branch,
        isDetached: snapshot.isDetached,
        area: payload.area,
        statusRevision: snapshot.statusRevision,
        items,
        nextCursor: page.nextCursor,
        truncated: snapshot.truncated,
      }
    })
  }

  private async diff(
    device: MobileDevice,
    payload: Extract<GitPayload, { op: 'git.diff' }>
  ): Promise<MobileGitDiff> {
    const initial = await this.prepare(device, payload.projectId)
    return withGitLock(initial.root.canonicalPath, async () => {
      const prepared = await this.prepareForLock(device, payload.projectId, initial)
      const before = await this.snapshots.read(prepared.root)
      if (before.statusRevision !== payload.expectedStatusRevision)
        throw new GitReadError('stale_git')
      await this.prepareForLock(device, payload.projectId, prepared)
      const change = this.store.requireChange(payload.changeId, {
        deviceId: device.deviceId,
        projectId: prepared.project.projectId,
        rootKey: prepared.rootKey,
        statusRevision: before.statusRevision,
      })
      if (!change.diffAvailable) throw new GitReadError('resource_unavailable')
      const result =
        change.status === '?'
          ? boundedMobileUntrackedDiff(await untrackedGitDiff(prepared.root, change.displayPath))
          : await this.local.diff(prepared.root, change.area, change.displayPath)
      assertSafeGitDiff(result.diff)
      const after = await this.snapshots.read(prepared.root)
      if (after.statusRevision !== before.statusRevision) throw new GitReadError('stale_git')
      await this.prepareForLock(device, payload.projectId, prepared)
      return {
        changeId: change.changeId,
        displayPath: change.displayPath,
        area: change.area,
        statusRevision: before.statusRevision,
        diff: result.diff,
        truncated: result.truncated,
        diffHash: result.diffHash,
      }
    })
  }

  private async prepare(
    device: MobileDevice,
    projectId: string,
    requiredScope: MobileGitRequiredScope = 'git:read'
  ): Promise<PreparedGitProject> {
    const current = this.deps.getDevice(device.deviceId)
    if (
      !current ||
      current.revoked ||
      !current.scopes.includes('git:read') ||
      !current.scopes.includes(requiredScope)
    )
      throw new GitReadError('scope_denied')
    const project = this.deps.getProjects().find((candidate) => candidate.projectId === projectId)
    if (!project) throw new GitReadError('project_unavailable')
    if (project.available === false) throw new GitReadError('origin_unavailable')
    if (!isLocalGitProject(project)) throw new GitReadError('origin_unavailable')
    const root = await this.workspaceRoot(project)
    return { project, root, rootKey: mobileGitRootKey(root) }
  }

  private async prepareForLock(
    device: MobileDevice,
    projectId: string,
    expected: PreparedGitProject,
    requiredScope: MobileGitRequiredScope = 'git:read'
  ): Promise<PreparedGitProject> {
    const prepared = await this.prepare(device, projectId, requiredScope)
    if (prepared.rootKey !== expected.rootKey) throw new GitReadError('stale_git')
    return prepared
  }

  private async workspaceRoot(project: MobileProjectRef): Promise<WorkspaceRoot> {
    try {
      const root = await resolveWorkspaceRoot(project.workspacePath)
      if (!this.deps.isWorkspaceTrusted(root.canonicalPath))
        throw new GitReadError('resource_forbidden')
      return root
    } catch (error) {
      if (error instanceof GitReadError) throw error
      throw new GitReadError('project_unavailable')
    }
  }

  private firstPage(
    device: MobileDevice,
    prepared: PreparedGitProject,
    snapshot: GitSnapshot,
    area: MobileGitArea
  ) {
    const changes = snapshot.revisionEntries
      .filter((entry) => entry.area === area)
      .map((entry) =>
        this.store.remember({
          deviceId: device.deviceId,
          projectId: prepared.project.projectId,
          rootKey: prepared.rootKey,
          statusRevision: snapshot.statusRevision,
          targetPath: entry.displayPath,
          sourceHash: entry.sourceHash,
          displayPath: entry.displayPath,
          status: entry.status,
          area: entry.area,
          addedLines: 0,
          removedLines: 0,
          diffAvailable: true,
        })
      )
    return this.store.firstPage(
      device.deviceId,
      prepared.project.projectId,
      prepared.rootKey,
      area,
      snapshot.statusRevision,
      changes.map((change) => change.changeId)
    )
  }
}
