import { describe, expect, it, vi } from 'vitest'
import { RunLearningTransportClient } from '../electron/pi/runLearningExtension'

const submission = {
  runId: '11111111-1111-4111-8111-111111111111',
  contractVersion: 1,
  proposals: [],
  nothingReusableReason: 'No reusable learning was found in this Run.',
}

describe('RunLearningTransportClient', () => {
  it('waits for main-process persistence acknowledgement', async () => {
    const sent = vi.fn()
    const client = new RunLearningTransportClient(sent)
    const pending = client.submit(submission)

    expect(sent).toHaveBeenCalledWith(expect.objectContaining({ requestId: 'run-learning-1' }))
    client.receive('run-learning-1')
    await expect(pending).resolves.toBeUndefined()
  })

  it('surfaces a main-process rejection to Pi', async () => {
    const client = new RunLearningTransportClient(vi.fn())
    const pending = client.submit(submission)

    client.receive('run-learning-1', 'Evidence is no longer accepted.')
    await expect(pending).rejects.toThrow('Evidence is no longer accepted.')
  })
})
