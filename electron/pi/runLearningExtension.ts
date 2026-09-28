import type { InlineExtension } from '@earendil-works/pi-coding-agent'
import { Type } from 'typebox'
import {
  type RunLearningSubmission,
  runLearningSubmissionSchema,
} from '../../src/lib/projectLearning'
import type { LearningContext } from './sidecarTypes'

const TOOL = 'openpi_submit_run_learnings'

export function createRunLearningExtension(
  context: () => LearningContext | null,
  submit: (submission: RunLearningSubmission) => Promise<void>
): InlineExtension {
  return {
    name: 'openpi-run-learning',
    factory: (pi) => {
      pi.on('before_agent_start', (event) => {
        const active = pi.getActiveTools().filter((name) => name !== TOOL)
        const current = context()
        pi.setActiveTools(current ? [...active, TOOL] : active)
        if (!current) return
        const envelope = [
          `Run summary: ${current.summary}`,
          `Passed checks: ${current.checks.map((check) => check.label).join('; ') || 'none recorded'}`,
          `Reviewed files: ${current.files.join(', ') || 'none recorded'}`,
          `Allowed evidence: ${current.evidenceUris.join(', ')}`,
        ].join('\n')
        return {
          systemPrompt: `${event.systemPrompt}\n\nReview only this accepted Run envelope:\n${envelope}\n\nSubmit zero to two reusable project-memory proposals with ${TOOL}; every citation must use a supplied evidence URI. Do not invent evidence or include command strings.`,
        }
      })
      pi.registerTool({
        name: TOOL,
        label: 'Submit Run Learnings',
        description:
          'Submit reviewed, evidence-backed reusable learnings from the active accepted Run.',
        parameters: Type.Object({
          proposals: Type.Array(
            Type.Object({
              kind: Type.Union([
                Type.Literal('fact'),
                Type.Literal('convention'),
                Type.Literal('decision'),
                Type.Literal('pitfall'),
              ]),
              title: Type.String(),
              body: Type.String(),
              tags: Type.Array(Type.String()),
              confidence: Type.Union([
                Type.Literal('low'),
                Type.Literal('medium'),
                Type.Literal('high'),
              ]),
              evidenceUris: Type.Array(Type.String()),
            }),
            { maxItems: 2 }
          ),
          nothingReusableReason: Type.Optional(Type.String()),
        }),
        async execute(_id, raw) {
          const current = context()
          if (!current)
            return {
              content: [{ type: 'text', text: 'No accepted Run learning context is active.' }],
              details: {},
            }
          const parsed = runLearningSubmissionSchema.safeParse({
            ...(typeof raw === 'object' && raw !== null ? raw : {}),
            runId: current.runId,
            contractVersion: current.contractVersion,
          })
          if (!parsed.success)
            return {
              content: [
                { type: 'text', text: 'Learning submission did not meet the reviewed contract.' },
              ],
              details: {},
            }
          try {
            await submit(parsed.data)
          } catch (error) {
            return {
              content: [
                {
                  type: 'text',
                  text: `Learning submission was rejected: ${error instanceof Error ? error.message : String(error)}`,
                },
              ],
              details: {},
            }
          }
          return {
            content: [{ type: 'text', text: 'Learning proposals persisted for human review.' }],
            details: {},
          }
        },
      })
    },
  }
}

export class RunLearningTransportClient {
  private serial = 0
  private readonly pending = new Map<
    string,
    { resolve: () => void; reject: (error: Error) => void; timeout: NodeJS.Timeout }
  >()

  constructor(
    private readonly send: (message: {
      type: 'run_learning_submission'
      requestId: string
      submission: RunLearningSubmission
    }) => void
  ) {}

  submit(submission: RunLearningSubmission): Promise<void> {
    const requestId = `run-learning-${++this.serial}`
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(requestId)
        reject(new Error('Learning submission timed out before Electron main acknowledged it.'))
      }, 5_000)
      this.pending.set(requestId, { resolve, reject, timeout })
      this.send({ type: 'run_learning_submission', requestId, submission })
    })
  }

  receive(requestId: string, error?: string): void {
    const pending = this.pending.get(requestId)
    if (!pending) return
    this.pending.delete(requestId)
    clearTimeout(pending.timeout)
    if (error) pending.reject(new Error(error))
    else pending.resolve()
  }

  rejectAll(reason: string): void {
    for (const [requestId, pending] of this.pending) {
      clearTimeout(pending.timeout)
      pending.reject(new Error(reason))
      this.pending.delete(requestId)
    }
  }
}
