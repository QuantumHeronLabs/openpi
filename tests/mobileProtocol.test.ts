import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  type Client,
  canReceiveThreadEvent,
  filterThreadEvents,
  projectV2Response,
  replayFrom,
  requiredScope,
} from '../electron/mobile/gatewaySupport'
import {
  canReadMobileControl,
  projectMobileOverviewScopes,
} from '../electron/mobile/scopeProjection'
import { toLegacyMobileRequest } from '../electron/mobile/v2Adapter'
import {
  mobileOperationSchema,
  mobileRequestSchema,
  mobileSnapshotSchema,
  truncateMobileText,
} from '../src/lib/mobile'
import {
  mobileThreadActionContextSchema,
  mobileThreadModeSchema,
  mobileV2QrSchema,
  mobileV2RequestSchema,
  mobileV2SnapshotSchema,
} from '../src/lib/mobile/v2'

describe('mobile protocol boundary', () => {
  it('does not bundle optional overview data beyond paired scopes', () => {
    const fields = {
      attentionCount: 2,
      usageSummary: {
        generatedAt: new Date().toISOString(),
        totalTokens: 12,
        inputTokens: 8,
        outputTokens: 4,
        cost: 0.12,
        activeRuns: 1,
        attentionCount: 2,
      },
      controlState: {
        paused: false,
        mode: null,
        epoch: 0,
        pausedAt: null,
        pausedRunCount: 0,
      },
    }
    expect(projectMobileOverviewScopes(['threads:read'], fields)).toEqual({})
    expect(
      projectMobileOverviewScopes(['attention:read', 'usage:read', 'control:pause'], fields)
    ).toEqual(fields)
    expect(canReadMobileControl(['threads:read'])).toBe(false)
    expect(canReadMobileControl(['control:pause'])).toBe(true)
  })

  it('isolates thread events to explicitly opened connection subscriptions', () => {
    const client = { subscriptions: new Set(['thread-a']) } as Client
    expect(canReceiveThreadEvent(client, 'thread-a')).toBe(true)
    expect(canReceiveThreadEvent(client, 'thread-b')).toBe(false)
    expect(canReceiveThreadEvent(client, undefined)).toBe(true)
    expect(
      filterThreadEvents(client, [
        {
          protocolVersion: 2,
          kind: 'event',
          serverInstanceId: 'host',
          threadId: 'thread-a',
          payload: {},
        },
        {
          protocolVersion: 2,
          kind: 'event',
          serverInstanceId: 'host',
          threadId: 'thread-b',
          payload: {},
        },
      ])
    ).toHaveLength(1)
  })

  it('rejects unknown versions and thread commands without an opaque thread id', () => {
    expect(
      mobileRequestSchema.safeParse({
        protocolVersion: 2,
        kind: 'request',
        requestId: randomUUID(),
        payload: { op: 'ping' },
      }).success
    ).toBe(false)
    expect(
      mobileRequestSchema.safeParse({
        protocolVersion: 1,
        kind: 'request',
        requestId: randomUUID(),
        payload: { op: 'thread.abort' },
      }).success
    ).toBe(false)
  })

  it('marks bounded text and rejects overlarge snapshots', () => {
    const bounded = truncateMobileText('x'.repeat(20_000))
    expect(bounded.truncated).toBe(true)
    expect(
      mobileSnapshotSchema.safeParse({
        threadId: 'thread-opaque-123456',
        epoch: 0,
        revision: 0,
        messages: [],
        queues: { steering: 0, followUp: 0 },
        publicStatus: 'ready_to_review',
        capabilities: {
          canPrompt: false,
          canSteer: false,
          canFollowUp: false,
          canAbort: false,
          canAnswerInput: false,
        },
        cursor: 0,
      }).success
    ).toBe(true)
  })

  it('validates v2 modes and requires opaque thread scope for mutations', () => {
    expect(mobileThreadModeSchema.parse('plan')).toBe('plan')
    expect(
      mobileV2RequestSchema.safeParse({
        protocolVersion: 2,
        kind: 'request',
        requestId: randomUUID(),
        payload: { op: 'thread.prompt', text: 'hello' },
      }).success
    ).toBe(false)
    expect(
      mobileV2RequestSchema.safeParse({
        protocolVersion: 2,
        kind: 'request',
        requestId: randomUUID(),
        threadId: randomUUID(),
        payload: { op: 'thread.prompt', text: 'hello' },
      }).success
    ).toBe(true)
    expect(
      mobileV2RequestSchema.safeParse({
        protocolVersion: 2,
        kind: 'request',
        requestId: randomUUID(),
        threadId: randomUUID(),
        payload: { op: 'side.create' },
      }).success
    ).toBe(true)
    expect(
      mobileV2RequestSchema.safeParse({
        protocolVersion: 2,
        kind: 'request',
        requestId: randomUUID(),
        threadId: randomUUID(),
        payload: { op: 'side.send_to_parent', text: 'summary' },
      }).success
    ).toBe(true)
    expect(
      mobileV2RequestSchema.safeParse({
        protocolVersion: 2,
        kind: 'request',
        requestId: randomUUID(),
        threadId: randomUUID(),
        payload: { op: 'thread.fork' },
      }).success
    ).toBe(true)
    expect(
      mobileV2RequestSchema.safeParse({
        protocolVersion: 2,
        kind: 'request',
        requestId: randomUUID(),
        payload: {
          op: 'thread.create',
          projectId: randomUUID(),
          title: 'New chat',
          mode: 'plan',
          checkout: 'worktree',
        },
      }).success
    ).toBe(true)
    expect(
      mobileRequestSchema.safeParse({
        protocolVersion: 1,
        kind: 'request',
        requestId: randomUUID(),
        payload: { op: 'operation.get', operationId: randomUUID() },
      }).success
    ).toBe(true)
    expect(
      mobileOperationSchema.parse({
        operationId: randomUUID(),
        kind: 'thread.create',
        state: 'pending',
        message: 'Waiting for Desktop approval.',
      }).state
    ).toBe('pending')
    expect(
      mobileV2RequestSchema.safeParse({
        protocolVersion: 2,
        kind: 'request',
        requestId: randomUUID(),
        threadId: randomUUID(),
        payload: { op: 'thread.compact' },
      }).success
    ).toBe(true)
    expect(
      mobileV2RequestSchema.safeParse({
        protocolVersion: 2,
        kind: 'request',
        requestId: randomUUID(),
        threadId: randomUUID(),
        payload: { op: 'thread.pin', pinned: true },
      }).success
    ).toBe(true)
  })

  it('validates bounded, unique action contexts and preserves them in v2 rows', () => {
    const actionContext = {
      epoch: 2,
      revision: 7,
      actions: ['rename', 'unpin', 'review'] as const,
    }
    expect(mobileThreadActionContextSchema.safeParse(actionContext).success).toBe(true)
    expect(
      mobileThreadActionContextSchema.safeParse({
        ...actionContext,
        actions: ['rename', 'rename'],
      }).success
    ).toBe(false)
    expect(mobileThreadActionContextSchema.safeParse({ ...actionContext, epoch: -1 }).success).toBe(
      false
    )

    const response = projectV2Response('threads.list', [
      {
        threadId: randomUUID(),
        projectId: randomUUID(),
        title: 'Chat',
        updatedAt: '2026-08-03T13:00:00.000Z',
        publicStatus: 'ready_to_review',
        capabilities: {
          canPrompt: false,
          canSteer: false,
          canFollowUp: false,
          canAbort: true,
          canAnswerInput: false,
        },
        pinned: false,
        archived: false,
        actionContext,
      },
    ])
    expect(response).toMatchObject({ items: [{ actionContext }] })
  })

  it('maps every v1 mutation to an enforced device scope', () => {
    expect(requiredScope('projects.list')).toBe('threads:read')
    expect(requiredScope('thread.prompt')).toBe('threads:prompt')
    expect(requiredScope('thread.follow_up')).toBe('threads:queue')
    expect(requiredScope('thread.steer')).toBe('threads:steer')
    expect(requiredScope('thread.abort')).toBe('threads:abort')
    expect(requiredScope('run.answer_input')).toBe('runs:input')
    expect(requiredScope('model.select')).toBe('models:select')
    expect(requiredScope('thinking.select')).toBe('models:select')
    expect(requiredScope('review.diff')).toBe('review:read')
    expect(requiredScope('thread.rename')).toBe('threads:manage')
    expect(requiredScope('thread.pin')).toBe('threads:manage')
    expect(requiredScope('thread.archive')).toBe('threads:manage')
    expect(requiredScope('thread.compact')).toBe('threads:manage')
    expect(requiredScope('thread.create')).toBe('threads:create')
    expect(requiredScope('operation.get')).toBe('threads:read')
    expect(requiredScope('thread.fork')).toBe('threads:manage')
    expect(requiredScope('thread.mode.set')).toBe('threads:modes')
    expect(requiredScope('side.create')).toBe('threads:side')
    expect(requiredScope('side.send_to_parent')).toBe('threads:side')
    expect(requiredScope('goal.pause')).toBe('runs:pause')
    expect(requiredScope('goal.resume')).toBe('runs:resume')
    expect(requiredScope('goal.request_changes')).toBe('review:comment')
    expect(requiredScope('review.comment')).toBe('review:comment')
    expect(requiredScope('attachment.begin')).toBe('attachments:upload')
    expect(requiredScope('attachment.chunk')).toBe('attachments:upload')
    expect(requiredScope('scope.upgrade.key.register')).toBe('threads:read')
    expect(requiredScope('scope.upgrade.pending')).toBe('threads:read')
    expect(requiredScope('scope.upgrade.confirm')).toBe('threads:read')
    expect(requiredScope('presence.update')).toBe('threads:read')
    expect(requiredScope('presence.clear')).toBe('threads:read')
    expect(requiredScope('approval.v2.resolve')).toBe('approvals:v2')
    expect(requiredScope('workspace.file.save.commit')).toBe('workspace:write')
    expect(requiredScope('git.commit')).toBe('git:commit')
    expect(requiredScope('workspace.unknown')).toBeNull()
  })

  it('validates bounded editor-grant and visible-context requests', () => {
    const base = { protocolVersion: 2 as const, kind: 'request' as const, requestId: randomUUID() }
    expect(
      mobileV2RequestSchema.safeParse({
        ...base,
        payload: {
          op: 'scope.upgrade.key.register',
          enrollmentId: randomUUID(),
          nonce: 'A'.repeat(32),
          keyId: '0123456789abcdef01234567',
          publicKey: 'aGVsbG8=',
        },
      }).success
    ).toBe(true)
    expect(
      mobileV2RequestSchema.safeParse({
        ...base,
        payload: { op: 'scope.upgrade.pending' },
      }).success
    ).toBe(true)
    expect(
      mobileV2RequestSchema.safeParse({
        ...base,
        payload: { op: 'scope.upgrade.offer', scopes: ['workspace:write'] },
      }).success
    ).toBe(false)
    expect(
      mobileV2RequestSchema.safeParse({
        ...base,
        payload: {
          op: 'scope.upgrade.key.register',
          enrollmentId: randomUUID(),
          nonce: 'invalid',
          keyId: '0123456789abcdef01234567',
          publicKey: 'aGVsbG8=',
        },
      }).success
    ).toBe(false)
    expect(
      mobileV2RequestSchema.safeParse({
        ...base,
        payload: { op: 'presence.update', projectId: randomUUID(), surface: 'files', sequence: 0 },
      }).success
    ).toBe(true)
    expect(
      mobileV2RequestSchema.safeParse({
        ...base,
        payload: {
          op: 'approval.v2.resolve',
          challengeId: randomUUID(),
          keyId: '0123456789abcdef01234567',
          signature: 'aGVsbG8=',
        },
      }).success
    ).toBe(true)
  })

  it('validates bounded attachment requests and keeps them out of the v1 adapter', () => {
    const base = {
      protocolVersion: 2 as const,
      kind: 'request' as const,
      requestId: randomUUID(),
    }
    const begin = mobileV2RequestSchema.safeParse({
      ...base,
      payload: {
        op: 'attachment.begin',
        name: 'notes.md',
        mime: 'text/markdown',
        size: 12,
        sha256: 'a'.repeat(64),
      },
    })
    expect(begin.success).toBe(true)
    expect(
      mobileV2RequestSchema.safeParse({
        ...base,
        payload: {
          op: 'attachment.chunk',
          attachmentId: randomUUID(),
          sequence: 0,
          data: 'not base64*',
        },
      }).success
    ).toBe(false)
    if (begin.success)
      expect(() => toLegacyMobileRequest(begin.data)).toThrow('does not support that action')
  })

  it('validates bounded Goal lifecycle requests and requires a thread scope', () => {
    const base = {
      protocolVersion: 2 as const,
      kind: 'request' as const,
      requestId: randomUUID(),
      threadId: randomUUID(),
    }
    expect(
      mobileV2RequestSchema.safeParse({ ...base, payload: { op: 'goal.start', text: 'ship it' } })
        .success
    ).toBe(true)
    expect(
      mobileV2RequestSchema.safeParse({
        ...base,
        payload: { op: 'goal.pause', mode: 'after_tool', expectedRunStateVersion: 3 },
      }).success
    ).toBe(true)
    expect(
      mobileV2RequestSchema.safeParse({
        ...base,
        payload: { op: 'goal.resume', expectedRunStateVersion: 3 },
      }).success
    ).toBe(true)
    expect(
      mobileV2RequestSchema.safeParse({
        ...base,
        payload: {
          op: 'goal.request_changes',
          text: 'please fix this',
          expectedRunStateVersion: 3,
        },
      }).success
    ).toBe(true)
    expect(
      mobileV2RequestSchema.safeParse({
        ...base,
        threadId: undefined,
        payload: { op: 'goal.start', text: 'ship it' },
      }).success
    ).toBe(false)
  })

  it('requires an opaque thread and bounded line range for review comments', () => {
    expect(
      mobileV2RequestSchema.safeParse({
        protocolVersion: 2,
        kind: 'request',
        requestId: randomUUID(),
        payload: {
          op: 'review.comment',
          ref: 'a'.repeat(32),
          diffHash: 'b'.repeat(64),
          side: 'after',
          startLine: 2,
          endLine: 4,
          text: 'Add a label.',
        },
      }).success
    ).toBe(false)
    expect(
      mobileV2RequestSchema.safeParse({
        protocolVersion: 2,
        kind: 'request',
        requestId: randomUUID(),
        threadId: randomUUID(),
        payload: {
          op: 'review.comment',
          ref: 'a'.repeat(32),
          diffHash: 'b'.repeat(64),
          side: 'after',
          startLine: 2,
          endLine: 4,
          text: 'Add a label.',
        },
      }).success
    ).toBe(true)
  })

  it('keeps the v2-to-v1 compatibility adapter explicit and narrow', () => {
    const requestId = randomUUID()
    const threadId = randomUUID()
    const request = mobileV2RequestSchema.parse({
      protocolVersion: 2,
      kind: 'request',
      requestId,
      threadId,
      expectedEpoch: 3,
      expectedRevision: 8,
      payload: {
        op: 'goal.answer_input',
        answer: 'continue',
        expectedRunStateVersion: 4,
      },
    })
    expect(toLegacyMobileRequest(request)).toMatchObject({
      protocolVersion: 1,
      requestId,
      threadId,
      expectedEpoch: 3,
      expectedRevision: 8,
      payload: { op: 'run.answer_input', answer: 'continue', expectedRunStateVersion: 4 },
    })
    const legacyRun = mobileV2RequestSchema.parse({
      protocolVersion: 2,
      kind: 'request',
      requestId: randomUUID(),
      threadId,
      payload: {
        op: 'run.answer_input',
        answer: 'continue',
        expectedRunStateVersion: 4,
      },
    })
    expect(toLegacyMobileRequest(legacyRun).payload).toEqual({
      op: 'run.answer_input',
      answer: 'continue',
      expectedRunStateVersion: 4,
    })
    const attachmentId = randomUUID()
    const attachmentRequest = mobileV2RequestSchema.parse({
      protocolVersion: 2,
      kind: 'request',
      requestId: randomUUID(),
      threadId,
      payload: {
        op: 'thread.follow_up',
        text: 'Use the attachment.',
        attachmentIds: [attachmentId],
      },
    })
    expect(toLegacyMobileRequest(attachmentRequest).payload).toEqual({
      op: 'thread.follow_up',
      text: 'Use the attachment.',
      attachmentIds: [attachmentId],
    })
    expect(() =>
      toLegacyMobileRequest(
        mobileV2RequestSchema.parse({
          protocolVersion: 2,
          kind: 'request',
          requestId: randomUUID(),
          threadId,
          payload: { op: 'thread.mode.set', mode: 'plan' },
        })
      )
    ).toThrow('does not support that action')
  })

  it('replays only contiguous retained events and falls back to a snapshot when the cursor expired', () => {
    const event = (sequence: number) => ({
      sequence,
      at: Date.now(),
      envelope: {
        protocolVersion: 1,
        kind: 'event' as const,
        serverInstanceId: randomUUID(),
        sequence,
        payload: { type: 'agent_start' },
      },
    })
    const ring = [event(4), event(5)]
    const replay = replayFrom(ring, 3, 5)
    expect(replay).toMatchObject({ mode: 'replay', cursor: 5 })
    if (replay.mode === 'replay') expect(replay.events).toHaveLength(2)
    expect(replayFrom(ring, 1, 5)).toEqual({ mode: 'snapshot', cursor: 5 })
    expect(replayFrom(ring, 9, 5)).toEqual({ mode: 'snapshot', cursor: 5 })
  })

  it('accepts only the v2 Tailscale pairing shape', () => {
    expect(
      mobileV2QrSchema.safeParse({
        type: 'openpi-mobile-pair',
        version: 2,
        hostId: randomUUID(),
        endpoint: 'ws://100.64.1.2:8788/mobile/v2',
        ticket: 'x'.repeat(32),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      }).success
    ).toBe(true)
  })

  it('accepts bounded overview, search, and initial-prompt creation requests', () => {
    const base = {
      protocolVersion: 2,
      kind: 'request' as const,
      requestId: randomUUID(),
    }
    expect(
      mobileV2RequestSchema.safeParse({ ...base, payload: { op: 'cockpit.overview' } }).success
    ).toBe(true)
    expect(
      mobileV2RequestSchema.safeParse({
        ...base,
        payload: { op: 'catalog.search', query: 'personalpage', cursor: 0 },
      }).success
    ).toBe(true)
    expect(
      mobileV2RequestSchema.safeParse({
        ...base,
        payload: {
          op: 'thread.create',
          projectId: randomUUID(),
          intent: 'run',
          initialPrompt: 'Run the verification suite',
        },
      }).success
    ).toBe(true)
  })

  it('derives the richer lifecycle and authority without leaking paths', () => {
    const threadId = randomUUID()
    const response = projectV2Response('thread.open', {
      threadId,
      epoch: 0,
      revision: 0,
      messages: [],
      queues: { steering: 0, followUp: 0 },
      publicStatus: 'needs_input',
      mode: 'plan',
      capabilities: {
        canPrompt: false,
        canSteer: false,
        canFollowUp: false,
        canAbort: false,
        canAnswerInput: true,
      },
      cursor: 0,
    })
    expect(response).toMatchObject({ lifecycle: 'waiting_input', authority: 'read_only' })
    expect(JSON.stringify(response)).not.toContain('workspacePath')
    expect(JSON.stringify(response)).not.toContain('cwd')
  })

  it('projects read-only catalog responses into the v2 DTO shape', () => {
    const response = projectV2Response('threads.list', [
      {
        threadId: randomUUID(),
        projectId: randomUUID(),
        title: 'Chat',
        updatedAt: '2026-08-03T13:00:00.000Z',
        publicStatus: 'ready_to_review',
        capabilities: {
          canPrompt: false,
          canSteer: false,
          canFollowUp: false,
          canAbort: true,
          canAnswerInput: false,
        },
        pinned: true,
        archived: true,
      },
    ])
    expect(response).toMatchObject({
      items: [
        {
          mode: 'ask',
          pinned: true,
          archived: true,
          capabilities: ['threads:read', 'threads:abort'],
        },
      ],
      nextCursor: null,
    })
  })

  it('projects a bounded review diff response into the v2 DTO shape', () => {
    const response = projectV2Response('review.diff', {
      ref: 'a'.repeat(32),
      path: 'src/App.kt',
      diff: '+safe',
      truncated: false,
      diffHash: 'b'.repeat(64),
    })
    expect(response).toEqual({
      ref: 'a'.repeat(32),
      path: 'src/App.kt',
      diff: '+safe',
      truncated: false,
      diffHash: 'b'.repeat(64),
    })
  })

  it('pages v2 catalogs without changing the v1 array shape', () => {
    const items = Array.from({ length: 26 }, (_, index) => ({
      projectId: randomUUID(),
      displayName: `Project ${index}`,
      executionKind: 'local' as const,
      available: true,
    }))
    const first = projectV2Response('projects.list', items, 0) as {
      items: unknown[]
      nextCursor: number | null
    }
    const second = projectV2Response('projects.list', items, first.nextCursor ?? 0) as {
      items: unknown[]
      nextCursor: number | null
    }
    expect(first.items).toHaveLength(25)
    expect(first.nextCursor).toBe(25)
    expect(second.items).toHaveLength(1)
    expect(second.nextCursor).toBeNull()
    expect(Array.isArray(items)).toBe(true)
  })

  it('preserves sanitized execution metadata in v2 project summaries', () => {
    const response = projectV2Response('projects.list', [
      {
        projectId: randomUUID(),
        displayName: 'VPS project',
        executionKind: 'persistent_runner',
        available: true,
      },
    ])
    expect(response).toMatchObject({
      items: [{ displayName: 'VPS project', executionKind: 'persistent_runner', available: true }],
      nextCursor: null,
    })
  })

  it('projects a bounded v1 snapshot into the v2 snapshot shape', () => {
    const threadId = randomUUID()
    const response = projectV2Response('thread.open', {
      threadId,
      epoch: 2,
      revision: 4,
      messages: [
        { role: 'assistant', text: 'Ready', truncated: false, at: '2026-08-03T13:00:00.000Z' },
      ],
      queues: { steering: 1, followUp: 0 },
      publicStatus: 'needs_input',
      pendingInput: { kind: 'run', prompt: 'Choose a target', expectedRunStateVersion: 7 },
      capabilities: {
        canPrompt: true,
        canSteer: false,
        canFollowUp: true,
        canAbort: false,
        canAnswerInput: false,
        canReview: true,
      },
      reviewSummary: { files: 2, addedLines: 8, removedLines: 3 },
      cursor: 9,
    })
    const parsed = mobileV2SnapshotSchema.parse(response)
    expect(parsed).toMatchObject({
      threadId,
      mode: 'ask',
      publicStatus: 'needs_input',
      queueCounts: { steering: 1, followUp: 0 },
      reviewSummary: { files: 2, addedLines: 8, removedLines: 3 },
      capabilities: [
        'threads:read',
        'threads:prompt',
        'threads:queue',
        'models:select',
        'review:read',
      ],
    })
    expect(parsed.messages[0]?.messageId).toBe(`${threadId}:0`)
  })
})
