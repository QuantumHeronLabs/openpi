import type { MobileProject, MobileThread } from '../../src/lib/mobile'
import type { MobileGitCapability, MobileWorkspaceCapability } from '../../src/lib/mobile/v2'
import { findThreadBySessionIdentity, getLiveThreadStates } from '../session/sessionHost'
import type { SessionIndexStore } from '../session/sessionIndex'
import type { MobileApprovalQueue } from './approval'
import { projectMobileAttention } from './attention'
import type { MobileSessionController } from './controller'
import { projectProjects, projectThreads } from './gatewaySupport'
import type { MobileProjection } from './projection'
import type { MobileDevice, MobileProjectRef, MobileStore } from './store'
import { resolveMobileThreadActions } from './threadActions'

export interface MobileV2CatalogDeps {
  store: MobileStore
  controller: MobileSessionController
  device: MobileDevice
  getProjects: () => MobileProjectRef[]
  getProjection: () => MobileProjection | null
  getSessionIndex: () => SessionIndexStore | null
  getPinnedSessionPaths: () => Set<string>
  syncIndex: () => void
  approvals: MobileApprovalQueue
  workspaceCapabilities?: (project: MobileProjectRef) => MobileWorkspaceCapability[]
  gitCapabilities?: (project: MobileProjectRef) => MobileGitCapability[]
}

export interface MobileV2Catalog {
  allProjects: () => MobileProjectRef[]
  projectRows: () => Array<
    MobileProject & {
      workspaceCapabilities?: MobileWorkspaceCapability[]
      gitCapabilities?: MobileGitCapability[]
    }
  >
  threadRows: (projectId: string) => MobileThread[]
  allThreads: () => MobileThread[]
  attentionItems: () => ReturnType<typeof projectMobileAttention>
}

/**
 * Builds a request-local v2 catalog. The cache is intentionally scoped to one
 * dispatch so projections do not retain stale thread or live-worker state.
 */
export function createMobileV2Catalog(deps: MobileV2CatalogDeps): MobileV2Catalog {
  let projectsCache: MobileProjectRef[] | null = null
  const threadsCache = new Map<string, MobileThread[]>()

  const allProjects = (): MobileProjectRef[] => {
    projectsCache ??= deps.getProjects()
    return projectsCache
  }

  const projectThreadRows = (rows: MobileThread[]): MobileThread[] =>
    rows.map((thread) => {
      const ref = deps.store.getThread(thread.threadId)
      const project = ref ? allProjects().find((item) => item.projectId === ref.projectId) : null
      const runtimeId = ref ? findThreadBySessionIdentity(ref.sessionPath, ref.sessionId) : null
      const liveState = runtimeId
        ? getLiveThreadStates().find((state) => state.threadId === runtimeId)
        : undefined
      const capabilities = deps.controller.capabilities(thread.threadId)
      const snapshot = deps.getProjection()?.snapshot(thread.threadId, capabilities)
      const remote = project
        ? deps.getSessionIndex()?.getRemoteWorkspace(project.workspacePath)
        : null
      return {
        ...thread,
        actionContext: {
          epoch: snapshot?.epoch ?? 0,
          revision: snapshot?.revision ?? 0,
          actions: resolveMobileThreadActions({
            archived: thread.archived,
            busy: liveState?.busy === true,
            canManage: capabilities.canManage === true,
            canPrompt: capabilities.canPrompt,
            canSideCreate: capabilities.canSideCreate === true,
            live: liveState !== undefined,
            local: remote === null,
            pinned: thread.pinned,
            reviewAvailable: Boolean(thread.reviewSummary),
            scopes: new Set(deps.device.scopes),
          }),
        },
      }
    })

  const threadRows = (projectId: string): MobileThread[] => {
    const cached = threadsCache.get(projectId)
    if (cached) return cached
    deps.syncIndex()
    const rows = projectThreads(
      deps.store.listThreads(projectId),
      (threadId) => deps.getProjection()?.status(threadId) ?? 'could_not_finish',
      (threadId) => deps.controller.capabilities(threadId),
      (threadId) => {
        const sessionPath = deps.store.getThread(threadId)?.sessionPath
        return sessionPath ? deps.getPinnedSessionPaths().has(sessionPath) : false
      },
      (threadId) => deps.getProjection()?.lifecycle(threadId),
      (threadId) => deps.getProjection()?.activity(threadId) ?? null
    )
    const withReviewEvidence = rows.map((thread) => {
      const reviewSummary = deps.controller.reviewSummary(thread.threadId)
      return reviewSummary ? { ...thread, reviewSummary } : thread
    })
    const projected = projectThreadRows(withReviewEvidence)
    threadsCache.set(projectId, projected)
    return projected
  }

  const allThreads = (): MobileThread[] =>
    allProjects().flatMap((project) => threadRows(project.projectId))

  const projectRows = (): Array<
    MobileProject & {
      workspaceCapabilities?: MobileWorkspaceCapability[]
      gitCapabilities?: MobileGitCapability[]
    }
  > => {
    const projects = allProjects()
    const sources = new Map(projects.map((project) => [project.projectId, project]))
    return projectProjects(projects).map((project) => {
      const source = sources.get(project.projectId)
      if (!source) return project
      const workspaceCapabilities = deps.workspaceCapabilities?.(source) ?? []
      const gitCapabilities = deps.gitCapabilities?.(source) ?? []
      return {
        ...project,
        ...(workspaceCapabilities.length > 0 ? { workspaceCapabilities } : {}),
        ...(gitCapabilities.length > 0 ? { gitCapabilities } : {}),
      }
    })
  }

  return {
    allProjects,
    projectRows,
    threadRows,
    allThreads,
    attentionItems: () =>
      projectMobileAttention(allProjects(), allThreads(), deps.approvals.listPending()),
  }
}
