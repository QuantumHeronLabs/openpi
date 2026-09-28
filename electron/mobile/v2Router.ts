import type { MobileV2Request } from '../../src/lib/mobile/v2'
import type { RunManager } from '../runs/manager'
import type { SessionIndexStore } from '../session/sessionIndex'
import type { MobileApprovalAuthority, MobileApprovalQueue } from './approval'
import type { MobileApprovalV2Authority } from './approvalV2'
import type { MobileAttachmentStore } from './attachments'
import type { MobileGlobalControl } from './control'
import type { MobileSessionController } from './controller'
import type { MobileFactoryStatus } from './factoryStatus'
import { deterministicGatewayError } from './gatewayError'
import type { MobileGatewaySession } from './gatewaySupport'
import type { MobileGitReads } from './gitReads'
import { listOperationalReceipts, type OperationalReadModel } from './operations'
import type { MobileProjection } from './projection'
import { canReadMobileControl, projectMobileOverviewScopes } from './scopeProjection'
import type { MobileScopeUpgradeAuthority } from './scopeUpgrade'
import type { MobileServiceLinks } from './serviceLinks'
import type { MobileDevice, MobileProjectRef, MobileStore } from './store'
import { dispatchMobileV2Approval } from './v2Approvals'
import { dispatchMobileV2Git } from './v2Git'
import { dispatchMobileV2Legacy } from './v2Legacy'
import { createMobileV2Catalog } from './v2Projection'
import { dispatchMobileV2Workspace } from './v2Workspace'
import type { MobileWorkspaceReads } from './workspaceReads'
import type { MobileWorkspaceWrites } from './workspaceWrites'

export interface MobileV2RouterDeps {
  getController: () => MobileSessionController | null
  getStore: () => MobileStore | null
  getProjection: () => MobileProjection | null
  getSessionIndex: () => SessionIndexStore | null
  getRunManager: () => RunManager | null
  getApprovalAuthority: () => MobileApprovalAuthority | null
  getApprovalV2Authority: () => MobileApprovalV2Authority | null
  getScopeUpgradeAuthority: () => MobileScopeUpgradeAuthority | null
  getAttachments: () => MobileAttachmentStore | null
  getGitReads: () => MobileGitReads | null
  getWorkspaceReads: () => MobileWorkspaceReads | null
  getWorkspaceWrites: () => MobileWorkspaceWrites | null
  getFactoryStatus: () => MobileFactoryStatus | null
  getServiceLinks: () => MobileServiceLinks | null
  getProjects: () => MobileProjectRef[]
  getPinnedSessionPaths: () => Set<string>
  syncIndex: () => void
  approvals: MobileApprovalQueue
  control: MobileGlobalControl
  operationalModel: OperationalReadModel
}

export function createMobileV2Router(
  deps: MobileV2RouterDeps
): (
  device: MobileDevice,
  request: MobileV2Request,
  session: MobileGatewaySession
) => Promise<unknown> {
  return async (device, request, session) => {
    const controller = deps.getController()
    if (!controller) throw new Error('internal unavailable')
    const store = deps.getStore()
    if (!store) throw new Error('mobile store unavailable')
    const workspaceReads = deps.getWorkspaceReads()
    const workspaceWrites = deps.getWorkspaceWrites()
    const gitReads = deps.getGitReads()
    const git = await dispatchMobileV2Git(gitReads, device, request, session.clientFeatures)
    if (git.handled) return git.result

    const workspace = await dispatchMobileV2Workspace(
      workspaceReads,
      workspaceWrites,
      device,
      request,
      session.clientFeatures
    )
    if (workspace.handled) return workspace.result
    const projects = deps.getProjects()
    const gitCapabilities = gitReads
      ? await gitReads.capabilities(device, projects, session.clientFeatures)
      : new Map()
    const catalog = createMobileV2Catalog({
      store,
      controller,
      device,
      getProjects: () => projects,
      getProjection: deps.getProjection,
      getSessionIndex: deps.getSessionIndex,
      getPinnedSessionPaths: deps.getPinnedSessionPaths,
      syncIndex: deps.syncIndex,
      approvals: deps.approvals,
      workspaceCapabilities: (project) => [
        ...(workspaceReads?.capabilities(device, project) ?? []),
        ...(workspaceWrites?.capabilities(device, project, session.clientFeatures) ?? []),
      ],
      gitCapabilities: (project) => gitCapabilities.get(project.projectId) ?? [],
    })
    const approval = dispatchMobileV2Approval(deps, device, request, session.connectionId)
    if (approval.handled) return approval.result
    if (request.payload.op === 'control.pause_all') {
      const runs = deps.getRunManager()
      if (!runs) throw new Error('run manager unavailable')
      return deps.control.pauseAll(request.payload.mode, runs)
    }
    if (request.payload.op === 'control.resume_all') {
      const authority = deps.getApprovalAuthority()
      const runs = deps.getRunManager()
      if (!authority || !runs) throw new Error('control authority unavailable')
      authority.resolveControlResume(
        device.deviceId,
        request.payload,
        deps.control.snapshot().epoch
      )
      return deps.control.resumeAll(runs)
    }
    if (deps.control.blocks(request.payload.op))
      throw new Error('Global mobile control is paused; resume from an approved desktop session.')

    if (request.payload.op === 'cockpit.overview') {
      const threads = catalog.allThreads()
      const recent = [...threads]
        .filter((thread) => !thread.archived)
        .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
        .slice(0, 50)
      const active = recent
        .filter(
          (thread) => thread.publicStatus === 'working' || thread.publicStatus === 'needs_input'
        )
        .slice(0, 25)
      const attention = catalog.attentionItems()
      const usage = deps.getSessionIndex()?.getUsageSummary({ days: 30 })
      const scopeFields = projectMobileOverviewScopes(device.scopes, {
        attentionCount: attention.length,
        usageSummary: {
          generatedAt: new Date().toISOString(),
          totalTokens: usage?.lifetime.totalTokens ?? 0,
          inputTokens: usage?.lifetime.inputTokens ?? 0,
          outputTokens: usage?.lifetime.outputTokens ?? 0,
          cost: usage?.lifetime.cost ?? 0,
          activeRuns: (deps.getRunManager()?.list() ?? []).filter(
            (run) => run.lifecycle !== 'terminal'
          ).length,
          attentionCount: attention.length,
        },
        controlState: deps.control.snapshot(),
      })
      return { generatedAt: new Date().toISOString(), active, recent, ...scopeFields }
    }
    if (request.payload.op === 'attention.list') {
      const all = catalog.attentionItems()
      const start = request.payload.cursor ?? 0
      const items = all.slice(start, start + 50)
      return {
        generatedAt: new Date().toISOString(),
        items,
        nextCursor: start + items.length < all.length ? start + items.length : null,
        ...(canReadMobileControl(device.scopes) ? { controlState: deps.control.snapshot() } : {}),
      }
    }
    if (request.payload.op === 'usage.summary') {
      const attention = catalog.attentionItems()
      const usage = deps.getSessionIndex()?.getUsageSummary({ days: 30 })
      return {
        generatedAt: new Date().toISOString(),
        totalTokens: usage?.lifetime.totalTokens ?? 0,
        inputTokens: usage?.lifetime.inputTokens ?? 0,
        outputTokens: usage?.lifetime.outputTokens ?? 0,
        cost: usage?.lifetime.cost ?? 0,
        activeRuns: (deps.getRunManager()?.list() ?? []).filter(
          (run) => run.lifecycle !== 'terminal'
        ).length,
        attentionCount: attention.length,
      }
    }
    if (request.payload.op === 'operations.overview')
      return deps.operationalModel.read(
        catalog.allProjects(),
        catalog.allThreads(),
        catalog.attentionItems(),
        store,
        {
          state: 'live',
          reason: 'Desktop is connected.',
        }
      )
    if (request.payload.op === 'operations.receipts.list')
      return listOperationalReceipts(
        store,
        request.payload.projectId,
        request.payload.threadId,
        request.payload.cursor ?? 0
      )
    if (request.payload.op === 'factory.list') {
      if (!session.clientFeatures.includes('factory_read_v1'))
        throw deterministicGatewayError('scope_denied', 'Factory status is unavailable.')
      const factory = deps.getFactoryStatus()
      if (!factory)
        throw deterministicGatewayError('internal_unavailable', 'Factory status is unavailable.')
      return factory.list(device)
    }
    if (request.payload.op === 'services.list') {
      if (!session.clientFeatures.includes('service_links_v1'))
        throw deterministicGatewayError('scope_denied', 'Service links are unavailable.')
      const services = deps.getServiceLinks()
      if (!services)
        throw deterministicGatewayError('internal_unavailable', 'Service links are unavailable.')
      return services.list(device, request.payload.projectId)
    }
    if (request.payload.op === 'catalog.search') {
      const query = request.payload.query.trim().toLocaleLowerCase()
      const projects = catalog.projectRows()
      const items: unknown[] = []
      for (const project of projects) {
        if (!query || project.displayName.toLocaleLowerCase().includes(query))
          items.push({ kind: 'project', project })
        for (const thread of catalog.threadRows(project.projectId)) {
          if (!query || thread.title.toLocaleLowerCase().includes(query))
            items.push({ kind: 'thread', projectName: project.displayName, thread })
          if (items.length >= 25) break
        }
        if (items.length >= 25) break
      }
      return { items, nextCursor: null }
    }

    if (request.payload.op === 'attachment.begin') {
      const attachments = deps.getAttachments()
      if (!attachments) throw new Error('attachments unavailable')
      return attachments.begin(device.deviceId, request.payload)
    }
    if (request.payload.op === 'attachment.chunk') {
      const attachments = deps.getAttachments()
      if (!attachments) throw new Error('attachments unavailable')
      return attachments.chunk(
        device.deviceId,
        request.payload.attachmentId,
        request.payload.sequence,
        request.payload.data
      )
    }
    if (request.payload.op === 'attachment.commit') {
      const attachments = deps.getAttachments()
      if (!attachments) throw new Error('attachments unavailable')
      return attachments.commit(device.deviceId, request.payload.attachmentId)
    }
    if (request.payload.op === 'attachment.cancel') {
      const attachments = deps.getAttachments()
      if (!attachments) throw new Error('attachments unavailable')
      attachments.cancel(device.deviceId, request.payload.attachmentId)
      return { ok: true }
    }

    if (request.payload.op === 'thread.mode.set') {
      if (request.payload.mode === 'side')
        throw deterministicGatewayError(
          'internal_unavailable',
          'This Desktop version does not support that action.'
        )
      return controller.setMode(
        request.threadId ?? '',
        request.payload.mode,
        request.expectedEpoch,
        request.expectedRevision
      )
    }
    if (request.payload.op === 'goal.start')
      return controller.startGoal(
        device,
        request.threadId ?? '',
        request.payload.text,
        request.requestId
      )
    if (request.payload.op === 'goal.pause')
      return controller.pauseGoal(
        request.threadId ?? '',
        request.payload.mode,
        request.payload.expectedRunStateVersion
      )
    if (request.payload.op === 'goal.resume')
      return controller.resumeGoal(request.threadId ?? '', request.payload.expectedRunStateVersion)
    if (request.payload.op === 'goal.request_changes')
      return controller.requestGoalChanges(
        request.threadId ?? '',
        request.payload.text,
        request.payload.expectedRunStateVersion,
        device.deviceId,
        request.requestId
      )
    if (request.payload.op === 'side.create')
      return controller.createSide(
        request.threadId ?? '',
        request.expectedEpoch,
        request.expectedRevision
      )
    if (request.payload.op === 'side.send_to_parent')
      return controller.sendSideToParent(
        device,
        request.threadId ?? '',
        request.payload.text,
        request.requestId
      )
    if (request.payload.op === 'thread.history')
      throw deterministicGatewayError(
        'internal_unavailable',
        'This Desktop version does not support that action.'
      )

    return dispatchMobileV2Legacy(
      {
        store,
        controller,
        getProjection: deps.getProjection,
        getProjects: deps.getProjects,
        getPinnedSessionPaths: deps.getPinnedSessionPaths,
        syncIndex: deps.syncIndex,
        projectRows: catalog.projectRows,
      },
      device,
      request
    )
  }
}
