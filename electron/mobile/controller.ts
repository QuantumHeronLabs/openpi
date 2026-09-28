import { randomUUID } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { modelInfoSchema } from '../../src/lib/ipc'
import type {
  MobileCapabilities,
  MobileGoalSummary,
  MobileOperation,
  MobileRequest,
  MobileReviewDiff,
  MobileReviewSummary,
  MobileSnapshot,
} from '../../src/lib/mobile'
import { mobileModelSchema } from '../../src/lib/mobile'
import { mobileModelSelectionReceiptSchema, mobileV2ModelSchema } from '../../src/lib/mobile/v2'
import type { RunState } from '../../src/lib/runs'
import type { SidecarMessage } from '../pi/sidecar'
import type { RemotePolicyRequest } from '../pi/sidecarTypes'
import type { RemoteConnectionManager } from '../remote/connectionManager'
import type { RunManager } from '../runs/manager'
import { performanceTracker } from '../services/performance'
import { saveModelPreference } from '../session/modelPreference'
import {
  applyThreadModelSelection,
  createRequestId,
  findThreadBySessionIdentity,
  getLiveThreadStates,
  requestToThread,
  sendToThread,
  startBackgroundSession,
} from '../session/sessionHost'
import type { SessionIndexStore } from '../session/sessionIndex'
import { resolveMobileAttachments } from './attachmentPrompt'
import type { MobileAttachmentStore } from './attachments'
import {
  forkInactiveSession,
  type MobileSessionManagement,
  readInactiveSessionId,
  renameInactiveSession,
  setInactiveSessionMode,
} from './manage'
import { remoteOperationHash, sanitizeMobileSummary, validateMobileCommandText } from './policy'
import type { MobileProjection } from './projection'
import type { MobileDevice, MobileStore } from './store'

export class MobileSessionController {
  constructor(
    private readonly store: MobileStore,
    private readonly index: SessionIndexStore,
    private readonly projection: MobileProjection,
    private readonly runs: RunManager,
    private readonly isWorkspaceTrusted: (workspacePath: string) => boolean = () => false,
    private readonly remoteConnections: RemoteConnectionManager | null = null,
    private readonly getReviewSummary: (
      workspacePath: string
    ) => MobileReviewSummary | undefined = () => undefined,
    private readonly getReviewDiff: (
      workspacePath: string,
      ref: string
    ) => MobileReviewDiff | undefined = () => undefined,
    private readonly management: MobileSessionManagement | null = null,
    private readonly requestApproval:
      | ((request: RemotePolicyRequest) => Promise<boolean>)
      | null = null,
    private readonly attachments: MobileAttachmentStore | null = null
  ) {}

  private readonly operations = new Map<string, MobileOperation>()

  capabilities(threadId: string): MobileCapabilities {
    const ref = this.store.getThread(threadId)
    if (ref?.sessionPath.endsWith('.jsonl.archived')) {
      return {
        canPrompt: false,
        canSteer: false,
        canFollowUp: false,
        canAbort: false,
        canAnswerInput: false,
        canReview: false,
        canReviewComment: false,
        canManage: Boolean(this.management),
        canCreate: false,
        canSetMode: false,
        canGoalStart: false,
        canGoalPause: false,
        canGoalResume: false,
        canGoalRequestChanges: false,
        canSideCreate: false,
        canSideSendToParent: false,
        canUploadAttachments: false,
      }
    }
    const project = ref ? this.projectFor(ref.projectId) : null
    const runtimeId = ref ? findThreadBySessionIdentity(ref.sessionPath, ref.sessionId) : null
    const live =
      runtimeId !== null && getLiveThreadStates().some((state) => state.threadId === runtimeId)
    const workspaceTrusted = Boolean(project && this.isWorkspaceTrusted(project.workspacePath))
    const remote = project ? this.index.getRemoteWorkspace(project.workspacePath) : null
    const canAcquire = Boolean(
      project &&
        (!remote ||
          (remote.executionMode === 'ssh-workspace' && this.remoteConnections) ||
          (remote.executionMode === 'persistent-runner' && this.remoteConnections))
    )
    const run = live ? this.runs.list().find((item) => item.threadId === runtimeId) : undefined
    const activeRun = run && run.lifecycle !== 'terminal' ? run : undefined
    const goalMode = ref?.mode === 'goal'
    const parent = ref?.parentThreadId ? this.store.getThread(ref.parentThreadId) : null
    const parentProject = parent ? this.projectFor(parent.projectId) : null
    const parentRemote = parentProject
      ? this.index.getRemoteWorkspace(parentProject.workspacePath)
      : null
    const parentCanAcquire = Boolean(
      parentProject &&
        (!parentRemote ||
          (parentRemote.executionMode === 'ssh-workspace' && this.remoteConnections) ||
          (parentRemote.executionMode === 'persistent-runner' && this.remoteConnections))
    )
    return {
      canPrompt: workspaceTrusted && (live || canAcquire),
      canSteer: workspaceTrusted && (live || canAcquire),
      canFollowUp: workspaceTrusted && (live || canAcquire),
      canAbort: live,
      canAnswerInput: Boolean(run?.pendingInput),
      canReview: Boolean(project && this.getReviewSummary(project.workspacePath)),
      canReviewComment: Boolean(
        project &&
          workspaceTrusted &&
          (live || canAcquire) &&
          this.getReviewSummary(project.workspacePath)
      ),
      canManage: Boolean(this.management),
      canCreate: Boolean(this.management && !remote),
      canSetMode: Boolean(this.management && !live),
      canGoalStart: Boolean(
        workspaceTrusted &&
          goalMode &&
          (live || canAcquire) &&
          (!activeRun || activeRun.lifecycle === 'paused')
      ),
      canGoalPause: Boolean(
        goalMode && activeRun && !['paused', 'terminal'].includes(activeRun.lifecycle)
      ),
      canGoalResume: Boolean(goalMode && activeRun?.lifecycle === 'paused'),
      canGoalRequestChanges: Boolean(goalMode && activeRun?.reviewState === 'ready'),
      canSideCreate: Boolean(this.management && project && !remote),
      canSideSendToParent: Boolean(
        ref?.parentThreadId &&
          parent &&
          parentProject &&
          this.management &&
          parentCanAcquire &&
          this.isWorkspaceTrusted(parentProject.workspacePath)
      ),
      canUploadAttachments: Boolean(this.attachments && workspaceTrusted && (live || canAcquire)),
    }
  }

  setMode(
    threadId: string,
    mode: 'ask' | 'plan' | 'goal',
    expectedEpoch?: number,
    expectedRevision?: number
  ): { accepted: true; mode: 'ask' | 'plan' | 'goal' } {
    const ref = this.store.getThread(threadId)
    if (!ref || !this.management) throw new Error('thread mode unavailable')
    if (!this.projectFor(ref.projectId)) throw new Error('thread unavailable')
    const current = this.projection.snapshot(threadId, this.capabilities(threadId))
    if (expectedEpoch !== undefined && expectedEpoch !== current.epoch)
      throw new Error('stale thread epoch')
    if (expectedRevision !== undefined && expectedRevision !== current.revision)
      throw new Error('stale thread revision')
    const live = findThreadBySessionIdentity(ref.sessionPath, ref.sessionId)
    if (live && getLiveThreadStates().some((state) => state.threadId === live && state.busy))
      throw new Error('thread mode can only change while the chat is idle')
    setInactiveSessionMode(ref.sessionPath, mode)
    this.store.setThreadMode(ref.sessionPath, mode)
    this.projection.setMode(threadId, mode)
    return { accepted: true, mode }
  }

  goalSummary(threadId: string): MobileGoalSummary | null {
    const ref = this.store.getThread(threadId)
    if (!ref) return null
    const runtimeId = findThreadBySessionIdentity(ref.sessionPath, ref.sessionId)
    const run = runtimeId
      ? this.runs.list().find((item) => item.threadId === runtimeId)
      : this.runs.list().find((item) => item.sessionPath === ref.sessionPath)
    return run ? projectGoalSummary(run) : null
  }

  async startGoal(
    device: MobileDevice,
    threadId: string,
    text: string,
    requestId: string
  ): Promise<{ accepted: true; goal: MobileGoalSummary }> {
    const textError = validateMobileCommandText(text)
    if (textError) throw new Error(`invalid request: ${textError}`)
    const ref = this.store.getThread(threadId)
    if (!ref) throw new Error('thread unavailable')
    const project = this.projectFor(ref.projectId)
    if (!project || !this.isWorkspaceTrusted(project.workspacePath))
      throw new Error('desktop approval required: workspace is not trusted')
    if (ref.mode !== 'goal') {
      const current = this.projection.snapshot(threadId, this.capabilities(threadId))
      this.setMode(threadId, 'goal', current.epoch, current.revision)
    }
    const runtimeId = await this.ensureWorker(ref, project, requestId)
    const existing = this.runs
      .list()
      .find((item) => item.threadId === runtimeId && item.lifecycle !== 'terminal')
    if (existing) return { accepted: true, goal: projectGoalSummary(existing) }
    const state = this.runs.start(
      {
        threadId: runtimeId,
        sessionPath: ref.sessionPath,
        workspacePath: project.workspacePath,
        text,
      },
      'cancel'
    )
    const latest = this.projection.snapshot(threadId, this.capabilities(threadId))
    performanceTracker.beginSend(runtimeId)
    sendToThread(runtimeId, {
      type: 'prompt',
      intent: 'run',
      text,
      runContext: { id: state.id, epoch: state.runEpoch, contractVersion: state.contractVersion },
      origin: {
        origin: 'mobile',
        deviceId: device.deviceId,
        requestId,
        threadId,
        epoch: latest.epoch,
        mode: 'goal',
        workspaceTrusted: true,
      },
    })
    return { accepted: true, goal: projectGoalSummary(state) }
  }

  pauseGoal(threadId: string, mode: 'now' | 'after_tool', expectedStateVersion: number) {
    const run = this.requireGoalRun(threadId)
    if (!this.capabilities(threadId).canGoalPause) throw new Error('goal pause unavailable')
    return this.runs.pause(run.id, mode, expectedStateVersion)
  }

  resumeGoal(threadId: string, expectedStateVersion: number) {
    const run = this.requireGoalRun(threadId)
    if (!this.capabilities(threadId).canGoalResume) throw new Error('goal resume unavailable')
    return this.runs.resume(run.id, expectedStateVersion)
  }

  requestGoalChanges(
    threadId: string,
    text: string,
    expectedStateVersion: number,
    deviceId: string,
    requestId: string
  ) {
    const textError = validateMobileCommandText(text)
    if (textError) throw new Error(`invalid request: ${textError}`)
    const run = this.requireGoalRun(threadId)
    if (!this.capabilities(threadId).canGoalRequestChanges)
      throw new Error('goal review changes unavailable')
    const ref = this.store.getThread(threadId)
    if (!ref) throw new Error('thread unavailable')
    const latest = this.projection.snapshot(threadId, this.capabilities(threadId))
    return this.runs.requestChanges(run.id, text, expectedStateVersion, {
      origin: 'mobile',
      deviceId,
      requestId,
      threadId,
      epoch: latest.epoch,
      mode: 'goal',
      workspaceTrusted: true,
    })
  }

  async createSide(
    threadId: string,
    expectedEpoch?: number,
    expectedRevision?: number
  ): Promise<{ threadId: string }> {
    const ref = this.store.getThread(threadId)
    if (!ref || !this.management) throw new Error('side chat unavailable')
    const project = this.projectFor(ref.projectId)
    if (!project || this.index.getRemoteWorkspace(project.workspacePath))
      throw new Error('side chat is currently available for local workspaces only')
    const current = this.projection.snapshot(threadId, this.capabilities(threadId))
    if (expectedEpoch !== undefined && expectedEpoch !== current.epoch)
      throw new Error('stale thread epoch')
    if (expectedRevision !== undefined && expectedRevision !== current.revision)
      throw new Error('stale thread revision')
    if (!this.capabilities(threadId).canSideCreate) throw new Error('side chat unavailable')
    const live = findThreadBySessionIdentity(ref.sessionPath, ref.sessionId)
    if (live && getLiveThreadStates().some((state) => state.threadId === live && state.busy))
      throw new Error('side chat is available while the parent is idle')
    const sessionPath = forkInactiveSession(ref.sessionPath)
    setInactiveSessionMode(sessionPath, 'side')
    this.store.ensureThread({
      projectId: ref.projectId,
      sessionPath,
      sessionId: readInactiveSessionId(sessionPath),
      title: `Side: ${ref.title}`.slice(0, 256),
      updatedAt: new Date().toISOString(),
      mode: 'side',
      parentThreadId: ref.threadId,
    })
    await this.management.refresh()
    const created = this.store
      .listThreads(ref.projectId)
      .find((item) => item.sessionPath === sessionPath)
    if (!created) throw new Error('thread unavailable')
    this.projection.setMode(created.threadId, 'side')
    return { threadId: created.threadId }
  }

  async sendSideToParent(
    device: MobileDevice,
    sideThreadId: string,
    text: string,
    requestId: string
  ): Promise<{ accepted: true }> {
    const textError = validateMobileCommandText(text)
    if (textError) throw new Error(`invalid request: ${textError}`)
    const side = this.store.getThread(sideThreadId)
    const parent = side?.parentThreadId ? this.store.getThread(side.parentThreadId) : null
    if (!side || !parent || !this.capabilities(sideThreadId).canSideSendToParent)
      throw new Error('side handoff unavailable')
    const parentProject = this.projectFor(parent.projectId)
    if (!parentProject) throw new Error('thread unavailable')
    const runtimeId = await this.ensureWorker(parent, parentProject, requestId)
    const latest = this.projection.snapshot(parent.threadId, this.capabilities(parent.threadId))
    performanceTracker.beginSend(runtimeId)
    sendToThread(runtimeId, {
      type: 'follow_up',
      text: sanitizeMobileSummary(text),
      origin: {
        origin: 'mobile',
        deviceId: device.deviceId,
        requestId,
        threadId: parent.threadId,
        epoch: latest.epoch,
        mode: parent.mode ?? 'ask',
        workspaceTrusted: true,
      },
    })
    return { accepted: true }
  }

  private requireGoalRun(threadId: string) {
    const ref = this.store.getThread(threadId)
    if (!ref) throw new Error('thread unavailable')
    const runtimeId = findThreadBySessionIdentity(ref.sessionPath, ref.sessionId)
    const run = this.runs
      .list()
      .find((item) => item.threadId === runtimeId || item.sessionPath === ref.sessionPath)
    if (!run) throw new Error('goal unavailable')
    return run
  }

  private projectFor(projectId: string) {
    return this.store.listProjects().find((item) => item.projectId === projectId) ?? null
  }

  private async ensureWorker(
    ref: { threadId: string; projectId: string; sessionPath: string; sessionId: string },
    project: { workspacePath: string },
    requestId: string
  ): Promise<string> {
    const existing = findThreadBySessionIdentity(ref.sessionPath, ref.sessionId)
    if (existing && getLiveThreadStates().some((state) => state.threadId === existing)) {
      return existing
    }
    const retained = getLiveThreadStates().find(
      (state) => state.threadId === ref.threadId && state.live
    )
    if (retained) return retained.threadId
    if (!this.isWorkspaceTrusted(project.workspacePath))
      throw new Error('desktop approval required: workspace is not trusted')
    const remote = this.index.getRemoteWorkspace(project.workspacePath)
    if (remote) {
      if (!this.remoteConnections) throw new Error('thread unavailable')
      if (remote.executionMode === 'ssh-workspace') {
        await this.remoteConnections.workspaceOperation(
          remote.connectionId,
          remote.path,
          path.join(os.tmpdir(), 'openpi-ssh-workspaces', ref.threadId),
          {
            type: 'workspace_request',
            requestId: `mobile-authority-${requestId}`,
            operation: 'access',
            path: '.',
          }
        )
      }
    }
    await startBackgroundSession(project.workspacePath, {
      threadId: ref.threadId,
      sessionFile: ref.sessionPath,
    })
    const runtimeId = findThreadBySessionIdentity(ref.sessionPath, ref.sessionId)
    if (runtimeId && getLiveThreadStates().some((state) => state.threadId === runtimeId))
      return runtimeId
    const acquired = getLiveThreadStates().find((state) => state.threadId === ref.threadId)
    if (acquired) return acquired.threadId
    throw new Error('thread unavailable')
  }

  async open(device: MobileDevice, threadId: string): Promise<MobileSnapshot> {
    void device
    const ref = this.store.getThread(threadId)
    if (!ref) throw new Error('thread unavailable')
    this.projection.setMode(threadId, ref.mode ?? 'ask')
    const snapshot = this.projection.snapshot(threadId, this.capabilities(threadId))
    const page = await this.index.getSessionMessages(ref.sessionPath, { limit: 30 })
    this.projection.loadHistory(threadId, snapshot.epoch, page)
    const runtimeId = findThreadBySessionIdentity(ref.sessionPath, ref.sessionId)
    const run = runtimeId ? this.runs.list().find((item) => item.threadId === runtimeId) : undefined
    if (run?.pendingInput) {
      this.projection.setPendingInput(threadId, run.pendingInput.question, 'run', run.stateVersion)
    } else {
      this.projection.clearPendingInput(threadId)
    }
    return this.withReviewSummary(
      threadId,
      this.projection.snapshot(threadId, this.capabilities(threadId))
    )
  }

  private withReviewSummary(threadId: string, snapshot: MobileSnapshot): MobileSnapshot {
    const ref = this.store.getThread(threadId)
    const project = ref ? this.projectFor(ref.projectId) : null
    const reviewSummary = project ? this.getReviewSummary(project.workspacePath) : undefined
    return reviewSummary
      ? { ...snapshot, reviewSummary, capabilities: { ...snapshot.capabilities, canReview: true } }
      : snapshot
  }

  reviewSummary(threadId: string): MobileReviewSummary | undefined {
    const ref = this.store.getThread(threadId)
    const project = ref ? this.projectFor(ref.projectId) : null
    return project ? this.getReviewSummary(project.workspacePath) : undefined
  }

  async dispatch(device: MobileDevice, request: MobileRequest): Promise<unknown> {
    const threadId = request.threadId
    if (request.payload.op === 'operation.get') {
      const operation = this.operations.get(request.payload.operationId)
      if (!operation) throw new Error('operation unavailable')
      return operation
    }
    if (request.payload.op === 'thread.create') {
      if (!this.management) throw new Error('thread management unavailable')
      const project = this.projectFor(request.payload.projectId)
      if (!project || this.index.getRemoteWorkspace(project.workspacePath))
        throw new Error('thread creation is currently available for local workspaces only')
      if (!this.isWorkspaceTrusted(project.workspacePath))
        throw new Error('desktop approval required: workspace is not trusted')
      const intent = request.payload.intent ?? request.payload.mode ?? 'ask'
      const mode = intent === 'run' ? 'goal' : intent
      const checkout = request.payload.checkout ?? 'current'
      const title =
        request.payload.title?.trim() ||
        request.payload.initialPrompt?.trim().replace(/\s+/gu, ' ').slice(0, 96) ||
        undefined
      if (checkout === 'worktree') {
        const operationId = randomUUID()
        this.operations.set(operationId, {
          operationId,
          kind: 'thread.create',
          state: 'pending',
          message: 'Waiting for Desktop approval.',
        })
        void this.createWorktreeOperation(
          device,
          request.requestId,
          operationId,
          project.projectId,
          project.workspacePath,
          title,
          mode,
          request.payload.initialPrompt,
          intent
        )
        return { operationId }
      }
      const sessionPath = await this.management.create(project.workspacePath, title, mode)
      setInactiveSessionMode(sessionPath, mode)
      this.store.setThreadMode(sessionPath, mode)
      await this.management.refresh()
      const created = this.store
        .listThreads(project.projectId)
        .find((thread) => thread.sessionPath === sessionPath)
      if (!created) throw new Error('thread unavailable')
      if (request.payload.initialPrompt) {
        try {
          await this.startCreatedPrompt(
            device,
            created,
            project,
            request.payload.initialPrompt,
            intent,
            request.requestId
          )
        } catch {
          return {
            threadId: created.threadId,
            promptError: {
              retryable: true,
              message: 'Chat created, but the initial prompt could not start.',
            },
          }
        }
      }
      return { threadId: created.threadId }
    }
    if (!threadId) throw new Error('thread unavailable')
    const ref = this.store.getThread(threadId)
    if (!ref) throw new Error('thread unavailable')
    const project = this.projectFor(ref.projectId)
    if (!project) throw new Error('thread unavailable')
    const current = this.projection.snapshot(threadId, this.capabilities(threadId))
    if (request.expectedEpoch !== undefined && request.expectedEpoch !== current.epoch)
      throw new Error('stale thread epoch')
    if (request.expectedRevision !== undefined && request.expectedRevision !== current.revision)
      throw new Error('stale thread revision')
    switch (request.payload.op) {
      case 'review.diff': {
        if (!this.capabilities(threadId).canReview) throw new Error('review item unavailable')
        const diff = this.getReviewDiff(project.workspacePath, request.payload.ref)
        if (!diff) throw new Error('review item unavailable')
        return diff
      }
      case 'review.comment': {
        const capabilities = this.capabilities(threadId)
        if (!capabilities.canReviewComment)
          throw new Error('review comments are unavailable for this thread')
        const diff = this.getReviewDiff(project.workspacePath, request.payload.ref)
        if (!diff) throw new Error('review item unavailable')
        if (request.payload.diffHash && request.payload.diffHash !== diff.diffHash)
          throw new Error('review changed since diff')
        if (request.payload.endLine < request.payload.startLine)
          throw new Error('review line range is invalid')
        const selected = request.payload.selectedText
          ? `\nSelected text:\n${escapeComment(request.payload.selectedText)}`
          : ''
        const comment = `<file_comment path="${escapeComment(diff.path)}" side="${request.payload.side}" start_line="${request.payload.startLine}" end_line="${request.payload.endLine}">${selected}\n${escapeComment(request.payload.text)}\n</file_comment>`
        const runtimeId = await this.ensureWorker(ref, project, request.requestId)
        const latest = this.projection.snapshot(threadId, this.capabilities(threadId))
        sendToThread(runtimeId, {
          type: 'follow_up',
          text: comment,
          origin: {
            origin: 'mobile',
            deviceId: device.deviceId,
            requestId: request.requestId,
            threadId,
            epoch: latest.epoch,
            mode: ref.mode ?? 'ask',
            workspaceTrusted: true,
          },
        })
        return { accepted: true }
      }
      case 'models.list': {
        const runtimeId = await this.ensureWorker(ref, project, request.requestId)
        const response = await requestToThread<Extract<SidecarMessage, { type: 'models_result' }>>(
          runtimeId,
          { type: 'get_models', requestId: createRequestId() }
        )
        const items = response.models
          .flatMap((model) => {
            const parsed = modelInfoSchema.safeParse(model)
            return parsed.success ? [mobileModelSchema.parse(parsed.data)] : []
          })
          .slice(0, 200)
        return { items, nextCursor: null }
      }
      case 'model.select': {
        this.requireIdleTrusted(device, threadId, ref, project)
        const runtimeId = await this.ensureWorker(ref, project, request.requestId)
        const response = await requestToThread<
          Extract<import('../pi/sidecar').SidecarMessage, { type: 'model_set_result' }>
        >(runtimeId, {
          type: 'set_model',
          provider: request.payload.provider,
          modelId: request.payload.modelId,
          requestId: createRequestId(),
        })
        if (!response.ok) throw new Error(response.message ?? 'The selected model is unavailable.')
        const applied = mobileV2ModelSchema.safeParse(response.model)
        if (!applied.success) throw new Error('The selected model result was invalid.')
        saveModelPreference(this.index, {
          provider: applied.data.provider,
          modelId: applied.data.id,
        })
        applyThreadModelSelection(runtimeId, applied.data)
        this.projection.touch(threadId)
        const latest = this.projection.snapshot(threadId, this.capabilities(threadId))
        return mobileModelSelectionReceiptSchema.parse({
          accepted: true,
          kind: 'model_selection',
          status: 'applied',
          threadId,
          epoch: latest.epoch,
          revision: latest.revision,
          requested: { provider: request.payload.provider, id: request.payload.modelId },
          applied: applied.data,
          thinkingLevel: latest.thinkingLevel ?? null,
          completedAt: new Date().toISOString(),
        })
      }
      case 'thinking.select': {
        this.requireIdleTrusted(device, threadId, ref, project)
        const runtimeId = await this.ensureWorker(ref, project, request.requestId)
        sendToThread(runtimeId, { type: 'set_thinking', level: request.payload.level })
        return { accepted: true }
      }
      case 'thread.abort':
      case 'run.answer_input': {
        const runtimeId = findThreadBySessionIdentity(ref.sessionPath, ref.sessionId)
        if (!runtimeId || !getLiveThreadStates().some((state) => state.threadId === runtimeId))
          throw new Error('thread unavailable')
        if (request.payload.op === 'thread.abort') {
          if (!this.capabilities(threadId).canAbort) throw new Error('thread unavailable')
          if (
            this.runs
              .list()
              .some((run) => run.threadId === runtimeId && run.lifecycle !== 'terminal')
          )
            return { paused: this.runs.pauseThread(runtimeId) }
          sendToThread(runtimeId, { type: 'abort' })
          return { aborted: true }
        }
        const run = this.runs
          .list()
          .find((item) => item.threadId === runtimeId && item.pendingInput)
        if (!run) throw new Error('stale run')
        return this.runs.answerInput(
          run.id,
          request.payload.answer,
          request.payload.expectedRunStateVersion
        )
      }
      case 'thread.rename': {
        if (!this.capabilities(threadId).canManage || !this.management)
          throw new Error('thread management unavailable')
        const title = request.payload.title.trim()
        if (!title) throw new Error('chat title cannot be empty')
        const runtimeId = findThreadBySessionIdentity(ref.sessionPath, ref.sessionId)
        if (runtimeId && getLiveThreadStates().some((state) => state.threadId === runtimeId))
          sendToThread(runtimeId, { type: 'set_session_name', name: title.slice(0, 256) })
        else renameInactiveSession(ref.sessionPath, title.slice(0, 256))
        await this.management.refresh()
        return { accepted: true }
      }
      case 'thread.pin': {
        if (!this.capabilities(threadId).canManage || !this.management)
          throw new Error('thread management unavailable')
        this.management.setPinned(ref.sessionPath, request.payload.pinned)
        return { accepted: true, pinned: request.payload.pinned }
      }
      case 'thread.archive': {
        if (!this.capabilities(threadId).canManage || !this.management)
          throw new Error('thread management unavailable')
        const runtimeId = findThreadBySessionIdentity(ref.sessionPath, ref.sessionId)
        const live =
          runtimeId && getLiveThreadStates().some((state) => state.threadId === runtimeId)
        if (live && request.payload.archived)
          throw new Error('active chats must be archived from Desktop')
        await this.management.setArchived(ref.sessionPath, request.payload.archived)
        await this.management.refresh()
        return { accepted: true, archived: request.payload.archived }
      }
      case 'thread.compact': {
        if (!this.capabilities(threadId).canManage) throw new Error('thread management unavailable')
        const runtimeId = await this.ensureWorker(ref, project, request.requestId)
        const live = getLiveThreadStates().find((state) => state.threadId === runtimeId)
        if (live?.busy) throw new Error('compact is available while the chat is idle')
        sendToThread(runtimeId, {
          type: 'compact',
          requestId: request.requestId,
          ...(request.payload.customInstructions
            ? { customInstructions: request.payload.customInstructions }
            : {}),
        })
        return { accepted: true }
      }
      case 'thread.fork': {
        if (!this.capabilities(threadId).canManage || !this.management)
          throw new Error('thread management unavailable')
        if (this.index.getRemoteWorkspace(project.workspacePath))
          throw new Error('fork is currently available for local workspaces only')
        const runtimeId = findThreadBySessionIdentity(ref.sessionPath, ref.sessionId)
        const live = runtimeId
          ? getLiveThreadStates().find((state) => state.threadId === runtimeId)
          : null
        if (live?.busy) throw new Error('fork is available while the chat is idle')
        const sessionPath = forkInactiveSession(ref.sessionPath)
        await this.management.refresh()
        const created = this.store
          .listThreads(project.projectId)
          .find((thread) => thread.sessionPath === sessionPath)
        if (!created) throw new Error('thread unavailable')
        return { threadId: created.threadId }
      }
      case 'thread.prompt':
      case 'thread.follow_up':
      case 'thread.steer': {
        if (!this.capabilities(threadId).canPrompt)
          throw new Error('desktop approval required: mobile-origin policy unavailable')
        const textError = validateMobileCommandText(request.payload.text)
        if (textError) throw new Error(`invalid request: ${textError}`)
        if (
          request.payload.attachmentIds &&
          request.payload.attachmentIds.length > 0 &&
          !this.capabilities(threadId).canUploadAttachments
        )
          throw new Error('attachments unavailable')
        {
          const runtimeId = await this.ensureWorker(ref, project, request.requestId)
          const latest = this.projection.snapshot(threadId, this.capabilities(threadId))
          const resolved = resolveMobileAttachments(
            this.attachments,
            device.deviceId,
            request.payload.attachmentIds
          )
          const text = resolved.text
            ? `${request.payload.text}\n\n${resolved.text}`
            : request.payload.text
          const origin = {
            origin: 'mobile' as const,
            deviceId: device.deviceId,
            requestId: request.requestId,
            threadId,
            epoch: latest.epoch,
            mode: ref.mode ?? 'ask',
            workspaceTrusted: this.isWorkspaceTrusted(project.workspacePath),
          }
          const command =
            request.payload.op === 'thread.prompt'
              ? {
                  type: 'prompt' as const,
                  text,
                  ...(resolved.images.length > 0 ? { images: resolved.images } : {}),
                  origin,
                }
              : request.payload.op === 'thread.steer'
                ? {
                    type: 'steer' as const,
                    text,
                    ...(resolved.images.length > 0 ? { images: resolved.images } : {}),
                    origin,
                  }
                : {
                    type: 'follow_up' as const,
                    text,
                    ...(resolved.images.length > 0 ? { images: resolved.images } : {}),
                    origin,
                  }
          performanceTracker.beginSend(runtimeId)
          sendToThread(runtimeId, command)
          return { accepted: true }
        }
      }
      default:
        throw new Error('invalid request')
    }
  }

  private async createWorktreeOperation(
    device: MobileDevice,
    requestId: string,
    operationId: string,
    projectId: string,
    workspacePath: string,
    title: string | undefined,
    mode: 'ask' | 'plan' | 'goal',
    initialPrompt: string | undefined,
    intent: 'ask' | 'plan' | 'run'
  ): Promise<void> {
    const update = (patch: Partial<MobileOperation>) => {
      const current = this.operations.get(operationId)
      if (current) this.operations.set(operationId, { ...current, ...patch })
    }
    try {
      if (!this.requestApproval) throw new Error('desktop approval required for worktree creation')
      const approved = await this.requestApproval({
        requestId: `${requestId}:worktree`,
        context: {
          origin: 'mobile',
          deviceId: device.deviceId,
          requestId,
          threadId: operationId,
          epoch: 0,
          mode,
          workspaceTrusted: true,
        },
        toolName: 'worktree.create',
        toolCallId: operationId,
        operationHash: remoteOperationHash('worktree.create', { projectId, checkout: 'worktree' }),
        reason: 'Creating an isolated worktree requires Desktop approval.',
        input: { projectId, checkout: 'worktree' },
      })
      if (!approved) {
        update({ state: 'failed', message: 'Desktop denied worktree creation.' })
        return
      }
      update({ state: 'running', message: 'Creating isolated worktree.' })
      if (!this.management) throw new Error('thread management unavailable')
      const sessionPath = await this.management.create(workspacePath, title, mode, 'worktree')
      setInactiveSessionMode(sessionPath, mode)
      this.store.ensureThread({
        projectId,
        sessionPath,
        sessionId: readInactiveSessionId(sessionPath),
        title: title?.trim() || 'New chat',
        updatedAt: new Date().toISOString(),
        mode,
      })
      this.store.setThreadMode(sessionPath, mode)
      await this.management.refresh()
      const created = this.store
        .listThreads(projectId)
        .find((thread) => thread.sessionPath === sessionPath)
      if (!created) throw new Error('thread unavailable')
      if (initialPrompt) {
        const project = this.projectFor(projectId)
        if (!project) throw new Error('thread unavailable')
        try {
          await this.startCreatedPrompt(device, created, project, initialPrompt, intent, requestId)
        } catch {
          update({
            state: 'failed',
            message: 'Chat created, but the initial prompt could not start.',
            threadId: created.threadId,
          })
          return
        }
      }
      update({ state: 'succeeded', message: 'Worktree chat is ready.', threadId: created.threadId })
    } catch {
      update({ state: 'failed', message: 'Worktree chat could not be created.' })
    }
  }

  private async startCreatedPrompt(
    device: MobileDevice,
    ref: {
      threadId: string
      projectId: string
      sessionPath: string
      sessionId: string
      mode?: 'ask' | 'plan' | 'goal' | 'side'
    },
    project: { workspacePath: string },
    text: string,
    intent: 'ask' | 'plan' | 'run',
    requestId: string
  ): Promise<void> {
    const textError = validateMobileCommandText(text)
    if (textError) throw new Error(`invalid request: ${textError}`)
    if (intent === 'run') {
      await this.startGoal(device, ref.threadId, text, requestId)
      return
    }
    const runtimeId = await this.ensureWorker(ref, project, requestId)
    const latest = this.projection.snapshot(ref.threadId, this.capabilities(ref.threadId))
    performanceTracker.beginSend(runtimeId)
    sendToThread(runtimeId, {
      type: 'prompt',
      text,
      origin: {
        origin: 'mobile',
        deviceId: device.deviceId,
        requestId,
        threadId: ref.threadId,
        epoch: latest.epoch,
        mode: ref.mode ?? intent,
        workspaceTrusted: true,
      },
    })
  }

  private requireIdleTrusted(
    _device: MobileDevice,
    threadId: string,
    _ref: { threadId: string; projectId: string; sessionPath: string; sessionId: string },
    project: { workspacePath: string }
  ): void {
    if (!this.isWorkspaceTrusted(project.workspacePath))
      throw new Error('desktop approval required: workspace is not trusted')
    const live = getLiveThreadStates().find((state) => state.threadId === threadId)
    if (live?.busy) throw new Error('model and thinking selection is available while idle')
  }
}

export function findMobileThreadBySessionId(store: MobileStore, sessionId: string) {
  for (const project of store.listProjects()) {
    const match = store
      .listThreads(project.projectId)
      .find((thread) => thread.sessionId === sessionId)
    if (match) return match
  }
  return null
}

function escapeComment(value: string): string {
  return value.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;')
}

function projectGoalSummary(state: RunState): MobileGoalSummary {
  return {
    lifecycle: state.lifecycle,
    phase: state.phase,
    reviewState: state.reviewState,
    stateVersion: state.stateVersion,
    summary: state.outcome?.summary?.slice(0, 2048) ?? null,
    waitingReason: state.waitingReason,
    pendingInput: state.pendingInput
      ? { kind: 'run', prompt: state.pendingInput.question.slice(0, 1024) }
      : null,
  }
}
