import type { InlineExtension } from '@earendil-works/pi-coding-agent'
import { Type } from 'typebox'
import type { MemoryKind, RecallMatch } from '../../src/lib/projectLearning'

const TOOL = 'openpi_recall_project_memory'

export interface ProjectMemoryTransport {
  query(query: string, kinds: MemoryKind[], limit: number): Promise<RecallMatch[]>
}

export function createProjectMemoryExtension(
  enabled: () => boolean,
  transport: ProjectMemoryTransport
): InlineExtension {
  return {
    name: 'openpi-project-memory',
    factory: (pi) => {
      pi.on('before_agent_start', (event) => {
        const active = pi.getActiveTools().filter((name) => name !== TOOL)
        pi.setActiveTools(enabled() ? [...active, TOOL] : active)
        if (!enabled()) return
        return {
          systemPrompt: `${event.systemPrompt}\n\nApproved project memory is available through ${TOOL}. Recall only what is relevant and cite its evidence URIs in your response when you rely on it.`,
        }
      })
      pi.registerTool({
        name: TOOL,
        label: 'Recall Project Memory',
        description:
          'Read approved, evidence-backed project memory. This tool cannot modify memory, files, or settings.',
        parameters: Type.Object({
          query: Type.String({ minLength: 1, maxLength: 300 }),
          kinds: Type.Optional(
            Type.Array(
              Type.Union([
                Type.Literal('fact'),
                Type.Literal('convention'),
                Type.Literal('decision'),
                Type.Literal('pitfall'),
              ]),
              { maxItems: 4 }
            )
          ),
          limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 5 })),
        }),
        async execute(_id, raw) {
          if (!enabled())
            return {
              content: [
                { type: 'text', text: 'Project memory recall is disabled for this project.' },
              ],
              details: { memoryIds: [] as string[] },
            }
          const value = raw as { query?: unknown; kinds?: unknown; limit?: unknown }
          const query = typeof value.query === 'string' ? value.query.trim() : ''
          const kinds = Array.isArray(value.kinds)
            ? value.kinds.filter(
                (kind): kind is MemoryKind =>
                  kind === 'fact' ||
                  kind === 'convention' ||
                  kind === 'decision' ||
                  kind === 'pitfall'
              )
            : []
          const limit =
            typeof value.limit === 'number' && Number.isInteger(value.limit)
              ? Math.min(5, Math.max(1, value.limit))
              : 5
          if (!query)
            return {
              content: [{ type: 'text', text: 'A non-empty memory query is required.' }],
              details: { memoryIds: [] as string[] },
            }
          try {
            const matches = await transport.query(query, kinds, limit)
            const text = matches.length
              ? matches
                  .map(
                    (item) =>
                      `- [${item.kind}] ${item.title}: ${item.body}\n  Evidence: ${item.evidenceUris.join(', ')}`
                  )
                  .join('\n')
              : 'No approved project memory matched that query.'
            return {
              content: [{ type: 'text', text }],
              details: { memoryIds: matches.map((item) => item.id) },
            }
          } catch (error) {
            return {
              content: [
                {
                  type: 'text',
                  text: `Project memory recall failed: ${error instanceof Error ? error.message : String(error)}`,
                },
              ],
              details: { memoryIds: [] as string[] },
            }
          }
        },
      })
    },
  }
}

export class ProjectMemoryTransportClient implements ProjectMemoryTransport {
  private serial = 0
  private readonly pending = new Map<
    string,
    {
      resolve: (matches: RecallMatch[]) => void
      reject: (error: Error) => void
      timeout: NodeJS.Timeout
    }
  >()

  constructor(
    private readonly send: (message: {
      type: 'project_memory_query'
      requestId: string
      query: string
      kinds: MemoryKind[]
      limit: number
    }) => void
  ) {}

  query(query: string, kinds: MemoryKind[], limit: number): Promise<RecallMatch[]> {
    const requestId = `memory-${++this.serial}`
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(requestId)
        reject(new Error('Project memory query timed out.'))
      }, 5_000)
      this.pending.set(requestId, { resolve, reject, timeout })
      this.send({ type: 'project_memory_query', requestId, query, kinds, limit })
    })
  }

  receive(requestId: string, matches: RecallMatch[], error?: string): void {
    const pending = this.pending.get(requestId)
    if (!pending) return
    this.pending.delete(requestId)
    clearTimeout(pending.timeout)
    if (error) pending.reject(new Error(error))
    else pending.resolve(matches)
  }

  rejectAll(reason: string): void {
    for (const [id, pending] of this.pending) {
      clearTimeout(pending.timeout)
      pending.reject(new Error(reason))
      this.pending.delete(id)
    }
  }
}
