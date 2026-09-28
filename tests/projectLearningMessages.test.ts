import { describe, expect, it, vi } from 'vitest'
import { createSidecarMessageHandler } from '../electron/pi/messages'

function handlerWithLearningCallbacks() {
  const onProjectMemoryQuery = vi.fn()
  const onRunLearningSubmission = vi.fn()
  const onRunLearningRejected = vi.fn()
  const handler = createSidecarMessageHandler({
    getMainWindow: () => null,
    normalizeSessionReady: (payload) => payload,
    applySessionReady: vi.fn(),
    refreshSessionIndex: async () => {},
    resolveActiveCwd: () => null,
    showSystemNotification: vi.fn(),
    playSoundEffect: vi.fn(),
    getGitHost: async () => ({}) as never,
    emitSessionError: vi.fn(),
    emitOutputLine: vi.fn(),
    onProjectMemoryQuery,
    onRunLearningSubmission,
    onRunLearningRejected,
  })
  return { handler, onProjectMemoryQuery, onRunLearningSubmission, onRunLearningRejected }
}

describe('project learning sidecar boundaries', () => {
  it('validates and bounds memory queries before main handles them', () => {
    const { handler, onProjectMemoryQuery } = handlerWithLearningCallbacks()
    handler('thread-1', {
      type: 'project_memory_query',
      requestId: 'memory-1',
      query: '  project boundary  ',
      kinds: ['convention'],
      limit: 4,
    })
    handler('thread-1', {
      type: 'project_memory_query',
      requestId: 'memory-2',
      query: 'x'.repeat(301),
      kinds: [],
      limit: 5,
    } as never)

    expect(onProjectMemoryQuery).toHaveBeenCalledOnce()
    expect(onProjectMemoryQuery).toHaveBeenCalledWith('thread-1', {
      requestId: 'memory-1',
      query: 'project boundary',
      kinds: ['convention'],
      limit: 4,
    })
  })

  it('drops malformed Run-learning submissions at the process boundary', () => {
    const { handler, onRunLearningSubmission, onRunLearningRejected } =
      handlerWithLearningCallbacks()
    const submission = {
      runId: '11111111-1111-4111-8111-111111111111',
      contractVersion: 1,
      proposals: [],
      nothingReusableReason: 'No durable project learning was found.',
    }
    handler('thread-1', { type: 'run_learning_submission', requestId: 'learning-1', submission })
    handler('thread-1', {
      type: 'run_learning_submission',
      requestId: 'learning-2',
      submission: { ...submission, runId: 'not-a-run-id' },
    } as never)

    expect(onRunLearningSubmission).toHaveBeenCalledOnce()
    expect(onRunLearningSubmission).toHaveBeenCalledWith('thread-1', 'learning-1', submission)
    expect(onRunLearningRejected).toHaveBeenCalledWith(
      'thread-1',
      'learning-2',
      'Learning submission did not meet the reviewed contract.'
    )
  })
})
