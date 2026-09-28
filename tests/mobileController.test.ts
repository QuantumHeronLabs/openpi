import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { MobileRequest } from '../src/lib/mobile'

const {
  applyThreadModelSelection,
  createRequestId,
  findThreadBySessionIdentity,
  forkInactiveSession,
  getLiveThreadStates,
  readInactiveSessionId,
  requestToThread,
  sendToThread,
  setInactiveSessionMode,
  startBackgroundSession,
} = vi.hoisted(() => ({
  applyThreadModelSelection: vi.fn(),
  createRequestId: vi.fn(() => 'sidecar-request'),
  findThreadBySessionIdentity: vi.fn(),
  forkInactiveSession: vi.fn(),
  getLiveThreadStates: vi.fn(),
  readInactiveSessionId: vi.fn(),
  requestToThread: vi.fn(),
  sendToThread: vi.fn(),
  setInactiveSessionMode: vi.fn(),
  startBackgroundSession: vi.fn(),
}))

vi.mock('../electron/mobile/manage', () => ({
  forkInactiveSession,
  readInactiveSessionId,
  renameInactiveSession: vi.fn(),
  setInactiveSessionMode,
}))

vi.mock('../electron/session/sessionHost', () => ({
  applyThreadModelSelection,
  createRequestId,
  findThreadBySessionIdentity,
  getLiveThreadStates,
  requestToThread,
  sendToThread,
  startBackgroundSession,
}))

import { MobileSessionController } from '../electron/mobile/controller'

const thread = {
  threadId: '11111111-1111-4111-8111-111111111111',
  projectId: '22222222-2222-4222-8222-222222222222',
  sessionPath: 'C:\\sessions\\thread.jsonl',
  sessionId: '33333333-3333-4333-8333-333333333333',
  title: 'Inactive local chat',
  updatedAt: '2026-08-03T12:00:00.000Z',
}

const project = {
  projectId: thread.projectId,
  workspacePath: 'C:\\workspaces\\demo',
  displayName: 'demo',
}

function request(payload: MobileRequest['payload']): MobileRequest {
  return {
    protocolVersion: 1,
    kind: 'request',
    requestId: '44444444-4444-4444-8444-444444444444',
    threadId: thread.threadId,
    payload,
  } as MobileRequest
}

function createController(
  remoteConnections: unknown = null,
  management: Record<string, unknown> | null = null,
  requestApproval: ((request: unknown) => Promise<boolean>) | null = null,
  getReviewSummary: (() => unknown) | null = null,
  getReviewDiff: (() => unknown) | null = null
) {
  let revision = 0
  const store = {
    getThread: vi.fn((_id?: string) => thread),
    listProjects: vi.fn(() => [project]),
    listThreads: vi.fn(() => [thread]),
    ensureThread: vi.fn(),
    getThreadBySessionPath: vi.fn(),
    setThreadMode: vi.fn(),
  }
  const index = {
    getRemoteWorkspace: vi.fn<
      () => {
        connectionId: string
        path: string
        executionMode: 'ssh-workspace' | 'persistent-runner'
      } | null
    >(() => null),
    getSessionMessages: vi.fn(async () => []),
    getPref: vi.fn(() => null),
    setPref: vi.fn(),
  }
  const projection = {
    snapshot: vi.fn(() => ({
      threadId: thread.threadId,
      epoch: 0,
      revision,
      messages: [],
      queues: { steering: 0, followUp: 0 },
      publicStatus: 'ready_to_review' as const,
      capabilities: {
        canPrompt: true,
        canSteer: true,
        canFollowUp: true,
        canAbort: false,
        canAnswerInput: false,
      },
      cursor: 0,
    })),
    loadHistory: vi.fn(),
    setMode: vi.fn(),
    setPendingInput: vi.fn(),
    clearPendingInput: vi.fn(),
    touch: vi.fn(() => {
      revision += 1
    }),
  }
  const runs = { list: vi.fn(() => []) }
  const controller = new MobileSessionController(
    store as never,
    index as never,
    projection as never,
    runs as never,
    () => true,
    remoteConnections as never,
    (getReviewSummary ?? (() => undefined)) as never,
    (getReviewDiff ?? (() => undefined)) as never,
    management as never,
    requestApproval as never
  )
  return { controller, store, index, projection, runs }
}

describe('MobileSessionController inactive local acquisition', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    findThreadBySessionIdentity.mockReturnValue(null)
    getLiveThreadStates.mockReturnValue([])
    startBackgroundSession.mockImplementation(async () => {
      findThreadBySessionIdentity.mockReturnValue('runtime-1')
      getLiveThreadStates.mockReturnValue([{ threadId: 'runtime-1' }])
    })
  })

  it('advertises trusted local controls before a worker is live', () => {
    const { controller } = createController()
    expect(controller.capabilities(thread.threadId)).toMatchObject({
      canPrompt: true,
      canFollowUp: true,
      canSteer: true,
      canAbort: false,
    })
  })

  it('persists an idle Ask/Plan mode change without acquiring a worker', () => {
    const management = { refresh: vi.fn() }
    const { controller, store, projection } = createController(null, management)
    expect(controller.setMode(thread.threadId, 'plan')).toEqual({ accepted: true, mode: 'plan' })
    expect(setInactiveSessionMode).toHaveBeenCalledWith(thread.sessionPath, 'plan')
    expect(store.setThreadMode).toHaveBeenCalledWith(thread.sessionPath, 'plan')
    expect(projection.setMode).toHaveBeenCalledWith(thread.threadId, 'plan')
    expect(startBackgroundSession).not.toHaveBeenCalled()
  })

  it('projects a sanitized Goal summary from the existing RunManager state', () => {
    const { controller, runs } = createController()
    findThreadBySessionIdentity.mockReturnValue('runtime-1')
    runs.list.mockReturnValue([
      {
        threadId: 'runtime-1',
        lifecycle: 'waiting',
        phase: 'planning',
        reviewState: 'not_applicable',
        stateVersion: 7,
        outcome: { summary: 'Goal is waiting for input.' },
        waitingReason: 'user_input',
        pendingInput: { question: 'Choose a target' },
      },
    ] as never)
    expect(controller.goalSummary(thread.threadId)).toEqual({
      lifecycle: 'waiting',
      phase: 'planning',
      reviewState: 'not_applicable',
      stateVersion: 7,
      summary: 'Goal is waiting for input.',
      waitingReason: 'user_input',
      pendingInput: { kind: 'run', prompt: 'Choose a target' },
    })
  })

  it('rehydrates only the targeted local session before dispatching', async () => {
    const { controller, index } = createController()
    await controller.dispatch(
      { deviceId: 'device-1' } as never,
      request({ op: 'thread.prompt', text: 'run the tests' })
    )

    expect(startBackgroundSession).toHaveBeenCalledWith(project.workspacePath, {
      threadId: thread.threadId,
      sessionFile: thread.sessionPath,
    })
    expect(index.getRemoteWorkspace).toHaveBeenCalledWith(project.workspacePath)
    expect(sendToThread).toHaveBeenCalledWith(
      'runtime-1',
      expect.objectContaining({ type: 'prompt', text: 'run the tests' })
    )
  })

  it('returns the authoritative applied model receipt with fresh coordinates', async () => {
    requestToThread.mockResolvedValue({
      type: 'model_set_result',
      requestId: 'sidecar-request',
      ok: true,
      model: {
        id: 'model-opaque-2',
        name: 'Selected Model',
        provider: 'openai',
        reasoning: true,
        contextWindow: 200_000,
      },
    })
    const { controller, index, projection } = createController()

    const result = await controller.dispatch(
      { deviceId: 'device-1' } as never,
      request({ op: 'model.select', provider: 'openai', modelId: 'model-opaque-2' })
    )

    expect(result).toMatchObject({
      accepted: true,
      kind: 'model_selection',
      status: 'applied',
      threadId: thread.threadId,
      epoch: 0,
      revision: 1,
      requested: { provider: 'openai', id: 'model-opaque-2' },
      applied: {
        id: 'model-opaque-2',
        name: 'Selected Model',
        provider: 'openai',
        reasoning: true,
        contextWindow: 200_000,
      },
      thinkingLevel: null,
      completedAt: expect.any(String),
    })
    expect(projection.touch).toHaveBeenCalledWith(thread.threadId)
    expect(index.setPref).toHaveBeenCalledWith(
      'model.preferred',
      JSON.stringify({ provider: 'openai', modelId: 'model-opaque-2' })
    )
    expect(applyThreadModelSelection).toHaveBeenCalledWith('runtime-1', {
      id: 'model-opaque-2',
      name: 'Selected Model',
      provider: 'openai',
      reasoning: true,
      contextWindow: 200_000,
    })
    expect(requestToThread).toHaveBeenCalledWith(
      'runtime-1',
      expect.objectContaining({
        type: 'set_model',
        provider: 'openai',
        modelId: 'model-opaque-2',
      })
    )
  })

  it('fails closed when the sidecar omits the applied model', async () => {
    requestToThread.mockResolvedValue({
      type: 'model_set_result',
      requestId: 'sidecar-request',
      ok: true,
    })
    const { controller, projection } = createController()

    await expect(
      controller.dispatch(
        { deviceId: 'device-1' } as never,
        request({ op: 'model.select', provider: 'openai', modelId: 'model-opaque-2' })
      )
    ).rejects.toThrow('selected model result was invalid')
    expect(projection.touch).not.toHaveBeenCalled()
  })

  it('keeps remote projects gated until their existing authority path is wired', async () => {
    const { controller, index } = createController()
    index.getRemoteWorkspace.mockReturnValue({
      connectionId: 'connection-1',
      path: '/remote/project',
      executionMode: 'ssh-workspace',
    })
    expect(controller.capabilities(thread.threadId).canPrompt).toBe(false)
    await expect(
      controller.dispatch(
        { deviceId: 'device-1' } as never,
        request({ op: 'thread.prompt', text: 'run the tests' })
      )
    ).rejects.toThrow('desktop approval required')
    expect(startBackgroundSession).not.toHaveBeenCalled()
  })

  it('confirms SSH workspace authority before acquiring its local sidecar', async () => {
    const remoteConnections = { workspaceOperation: vi.fn(async () => null) }
    const { controller, index } = createController(remoteConnections)
    index.getRemoteWorkspace.mockReturnValue({
      connectionId: 'connection-1',
      path: '/remote/project',
      executionMode: 'ssh-workspace',
    })

    await controller.dispatch(
      { deviceId: 'device-1' } as never,
      request({ op: 'thread.prompt', text: 'run the tests' })
    )

    expect(remoteConnections.workspaceOperation).toHaveBeenCalledWith(
      'connection-1',
      '/remote/project',
      expect.stringContaining(thread.threadId),
      expect.objectContaining({ operation: 'access', path: '.' })
    )
    expect(startBackgroundSession).toHaveBeenCalledWith(project.workspacePath, {
      threadId: thread.threadId,
      sessionFile: thread.sessionPath,
    })
  })

  it('delegates Persistent Runner authority to the existing remote Pi host', async () => {
    const remoteConnections = { workspaceOperation: vi.fn(async () => null) }
    const { controller, index } = createController(remoteConnections)
    index.getRemoteWorkspace.mockReturnValue({
      connectionId: 'connection-1',
      path: '/remote/project',
      executionMode: 'persistent-runner',
    })

    await controller.dispatch(
      { deviceId: 'device-1' } as never,
      request({ op: 'thread.prompt', text: 'report the runner state' })
    )

    expect(remoteConnections.workspaceOperation).not.toHaveBeenCalled()
    expect(startBackgroundSession).toHaveBeenCalledWith(project.workspacePath, {
      threadId: thread.threadId,
      sessionFile: thread.sessionPath,
    })
  })

  it('routes rename and pin through main-owned management without a worker', async () => {
    const management = {
      setPinned: vi.fn(),
      setArchived: vi.fn(),
      refresh: vi.fn(),
    }
    const { controller } = createController(null, management)
    await controller.dispatch(
      { deviceId: 'device-1' } as never,
      request({ op: 'thread.rename', title: 'Renamed remotely' })
    )
    await controller.dispatch(
      { deviceId: 'device-1' } as never,
      request({ op: 'thread.pin', pinned: true })
    )
    expect(management.setPinned).toHaveBeenCalledWith(thread.sessionPath, true)
    expect(management.refresh).toHaveBeenCalledTimes(1)
    expect(startBackgroundSession).not.toHaveBeenCalled()
  })

  it('refuses archiving an active chat so mobile cannot change the foreground session', async () => {
    const management = {
      setPinned: vi.fn(),
      setArchived: vi.fn(),
      refresh: vi.fn(),
    }
    const { controller } = createController(null, management)
    findThreadBySessionIdentity.mockReturnValue('runtime-1')
    getLiveThreadStates.mockReturnValue([{ threadId: 'runtime-1' }])
    await expect(
      controller.dispatch(
        { deviceId: 'device-1' } as never,
        request({ op: 'thread.archive', archived: true })
      )
    ).rejects.toThrow('active chats must be archived from Desktop')
    expect(management.setArchived).not.toHaveBeenCalled()
  })

  it('compacts the targeted chat through its existing worker', async () => {
    const management = { setPinned: vi.fn(), setArchived: vi.fn(), refresh: vi.fn() }
    const { controller } = createController(null, management)
    await controller.dispatch(
      { deviceId: 'device-1' } as never,
      request({ op: 'thread.compact', customInstructions: 'Keep the API decisions.' })
    )
    expect(startBackgroundSession).toHaveBeenCalledWith(project.workspacePath, {
      threadId: thread.threadId,
      sessionFile: thread.sessionPath,
    })
    expect(sendToThread).toHaveBeenCalledWith('runtime-1', {
      type: 'compact',
      requestId: expect.any(String),
      customInstructions: 'Keep the API decisions.',
    })
  })

  it('forks an idle local chat through main-owned Pi session management', async () => {
    const management = { setPinned: vi.fn(), setArchived: vi.fn(), refresh: vi.fn() }
    const { controller, store } = createController(null, management)
    const forked = {
      ...thread,
      threadId: '55555555-5555-4555-8555-555555555555',
      sessionPath: 'C:\\sessions\\fork.jsonl',
    }
    store.listThreads.mockReturnValue([thread, forked])
    forkInactiveSession.mockReturnValue(forked.sessionPath)

    await expect(
      controller.dispatch({ deviceId: 'device-1' } as never, request({ op: 'thread.fork' }))
    ).resolves.toEqual({ threadId: forked.threadId })
    expect(forkInactiveSession).toHaveBeenCalledWith(thread.sessionPath)
    expect(management.refresh).toHaveBeenCalledTimes(1)
    expect(startBackgroundSession).not.toHaveBeenCalled()
  })

  it('creates a process-free Side fork with an opaque parent link', async () => {
    const management = { refresh: vi.fn() }
    const forked = {
      ...thread,
      threadId: '66666666-6666-4666-8666-666666666666',
      sessionPath: 'C:\\sessions\\side.jsonl',
      title: 'Side: Inactive local chat',
      mode: 'side' as const,
      parentThreadId: thread.threadId,
    }
    const { controller, store } = createController(null, management)
    store.listThreads.mockReturnValue([thread, forked])
    store.ensureThread.mockReturnValue(forked)
    forkInactiveSession.mockReturnValue(forked.sessionPath)
    readInactiveSessionId.mockReturnValue(forked.sessionId)

    await expect(controller.createSide(thread.threadId)).resolves.toEqual({
      threadId: forked.threadId,
    })
    expect(forkInactiveSession).toHaveBeenCalledWith(thread.sessionPath)
    expect(setInactiveSessionMode).toHaveBeenCalledWith(forked.sessionPath, 'side')
    expect(store.ensureThread).toHaveBeenCalledWith(
      expect.objectContaining({ mode: 'side', parentThreadId: thread.threadId })
    )
    expect(startBackgroundSession).not.toHaveBeenCalled()
  })

  it('hands a sanitized bounded Side summary to the parent worker', async () => {
    const management = { refresh: vi.fn() }
    const side = {
      ...thread,
      threadId: '77777777-7777-4777-8777-777777777777',
      sessionPath: 'C:\\sessions\\side.jsonl',
      mode: 'side' as const,
      parentThreadId: thread.threadId,
    }
    const { controller, store } = createController(null, management)
    store.getThread.mockImplementation((id?: string) => (id === side.threadId ? side : thread))
    await expect(
      controller.sendSideToParent(
        { deviceId: 'device-1' } as never,
        side.threadId,
        'Found C:\\Users\\cwade\\repo\\README.md',
        '88888888-8888-4888-8888-888888888888'
      )
    ).resolves.toEqual({ accepted: true })
    expect(sendToThread).toHaveBeenCalledWith(
      'runtime-1',
      expect.objectContaining({ type: 'follow_up', text: expect.not.stringContaining('C:\\Users') })
    )
  })

  it('keeps worktree creation behind Desktop approval and exposes an operation', async () => {
    const management = {
      create: vi.fn(async () => 'C:\\sessions\\worktree.jsonl'),
      setPinned: vi.fn(),
      setArchived: vi.fn(),
      refresh: vi.fn(),
    }
    const requestApproval = vi.fn(async () => false)
    const { controller } = createController(null, management, requestApproval)
    const result = await controller.dispatch(
      { deviceId: 'device-1' } as never,
      request({
        op: 'thread.create',
        projectId: project.projectId,
        title: 'Isolated worktree',
        mode: 'ask',
        checkout: 'worktree',
      })
    )
    const operationId = (result as { operationId: string }).operationId
    expect(operationId).toEqual(expect.any(String))
    expect(requestApproval).toHaveBeenCalledWith(
      expect.objectContaining({ toolName: 'worktree.create', toolCallId: operationId })
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
    await expect(
      controller.dispatch(
        { deviceId: 'device-1' } as never,
        request({ op: 'operation.get', operationId })
      )
    ).resolves.toMatchObject({ state: 'failed', message: 'Desktop denied worktree creation.' })
    expect(management.create).not.toHaveBeenCalled()
  })

  it('sends bounded structured review comments through the targeted worker', async () => {
    const management = { refresh: vi.fn() }
    const ref = 'a'.repeat(32)
    const { controller } = createController(
      null,
      management,
      null,
      () => ({ files: 1, addedLines: 1, removedLines: 0, items: [] }),
      () => ({
        ref,
        path: 'src/App.tsx',
        diff: '+safe',
        truncated: false,
        diffHash: 'a'.repeat(64),
      })
    )
    await controller.dispatch(
      { deviceId: 'device-1' } as never,
      request({
        op: 'review.comment',
        ref,
        side: 'after',
        startLine: 4,
        endLine: 5,
        selectedText: '<button />',
        text: 'Please add an accessible label.',
      })
    )
    expect(sendToThread).toHaveBeenCalledWith(
      'runtime-1',
      expect.objectContaining({
        type: 'follow_up',
        text: expect.stringContaining('&lt;button /&gt;'),
      })
    )
  })

  it('rejects a review comment when the displayed diff is stale', async () => {
    const management = { refresh: vi.fn() }
    const ref = 'b'.repeat(32)
    const { controller } = createController(
      null,
      management,
      null,
      () => ({ files: 1, addedLines: 1, removedLines: 0, items: [] }),
      () => ({
        ref,
        path: 'src/App.tsx',
        diff: '+changed',
        truncated: false,
        diffHash: 'c'.repeat(64),
      })
    )
    await expect(
      controller.dispatch(
        { deviceId: 'device-1' } as never,
        request({
          op: 'review.comment',
          ref,
          side: 'after',
          startLine: 1,
          endLine: 1,
          diffHash: 'd'.repeat(64),
          text: 'Please revisit this line.',
        })
      )
    ).rejects.toThrow('review changed since diff')
    expect(sendToThread).not.toHaveBeenCalled()
  })
})
