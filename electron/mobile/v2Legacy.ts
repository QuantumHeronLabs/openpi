import type { MobileProject } from '../../src/lib/mobile'
import type { MobileV2Request } from '../../src/lib/mobile/v2'
import type { MobileSessionController } from './controller'
import { projectProjects, projectThreads } from './gatewaySupport'
import type { MobileProjection } from './projection'
import type { MobileDevice, MobileProjectRef, MobileStore } from './store'
import { toLegacyMobileRequest } from './v2Adapter'

export interface MobileV2LegacyDeps {
  store: MobileStore
  controller: MobileSessionController
  getProjection: () => MobileProjection | null
  getProjects: () => MobileProjectRef[]
  getPinnedSessionPaths: () => Set<string>
  syncIndex: () => void
  projectRows?: () => Array<MobileProject & { workspaceCapabilities?: string[] }>
}

const ACTION_CONTEXT_MUTATIONS = new Set([
  'thread.rename',
  'thread.pin',
  'thread.archive',
  'thread.compact',
])

/** Routes mature v2 operations through the existing controller authority. */
export async function dispatchMobileV2Legacy(
  deps: MobileV2LegacyDeps,
  device: MobileDevice,
  request: MobileV2Request
): Promise<unknown> {
  const legacyRequest = toLegacyMobileRequest(request)
  switch (legacyRequest.payload.op) {
    case 'projects.list':
      return deps.projectRows?.() ?? projectProjects(deps.getProjects())
    case 'threads.list':
      deps.syncIndex()
      return projectThreads(
        deps.store.listThreads(legacyRequest.payload.projectId),
        (threadId) => deps.getProjection()?.status(threadId) ?? 'could_not_finish',
        (threadId) => deps.controller.capabilities(threadId),
        (threadId) => {
          const sessionPath = deps.store.getThread(threadId)?.sessionPath
          return sessionPath ? deps.getPinnedSessionPaths().has(sessionPath) : false
        },
        (threadId) => deps.getProjection()?.lifecycle(threadId),
        (threadId) => deps.getProjection()?.activity(threadId) ?? null
      )
    case 'thread.open': {
      const snapshot = await deps.controller.open(device, legacyRequest.payload.threadId)
      return {
        ...snapshot,
        goalSummary: deps.controller.goalSummary(legacyRequest.payload.threadId),
      }
    }
    case 'sync':
      return {
        projects: deps.projectRows?.() ?? projectProjects(deps.getProjects()),
        cursor: legacyRequest.payload.cursor ?? 0,
      }
    case 'ping':
      return { ok: true }
    default: {
      const result = await deps.controller.dispatch(device, legacyRequest)
      if (ACTION_CONTEXT_MUTATIONS.has(legacyRequest.payload.op))
        deps.getProjection()?.touch(legacyRequest.threadId ?? '')
      return result
    }
  }
}
