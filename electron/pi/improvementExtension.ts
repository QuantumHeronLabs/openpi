import type { InlineExtension } from '@earendil-works/pi-coding-agent'
import { Type } from 'typebox'
import type { ImprovementControlRequest } from '../../src/lib/improvement'

const TOOLS = [
  'openpi_improvement_status',
  'openpi_search_improvement_evidence',
  'openpi_open_improvement_evidence',
  'openpi_create_improvement_finding',
]

export interface ImprovementTransport {
  request(request: ImprovementControlRequest): Promise<string>
}

export class ImprovementTransportClient implements ImprovementTransport {
  private serial = 0
  private readonly pending = new Map<
    string,
    { resolve: (text: string) => void; reject: (error: Error) => void; timeout: NodeJS.Timeout }
  >()

  constructor(
    private readonly send: (message: {
      type: 'improvement_request'
      requestId: string
      request: ImprovementControlRequest
    }) => void
  ) {}

  request(request: ImprovementControlRequest): Promise<string> {
    const requestId = `improvement-${++this.serial}`
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(requestId)
        reject(new Error('Improvement request timed out.'))
      }, 5_000)
      this.pending.set(requestId, { resolve, reject, timeout })
      this.send({ type: 'improvement_request', requestId, request })
    })
  }

  receive(requestId: string, text: string, error?: string): void {
    const pending = this.pending.get(requestId)
    if (!pending) return
    this.pending.delete(requestId)
    clearTimeout(pending.timeout)
    if (error) pending.reject(new Error(error))
    else pending.resolve(text)
  }

  rejectAll(reason: string): void {
    for (const [requestId, pending] of this.pending) {
      clearTimeout(pending.timeout)
      pending.reject(new Error(reason))
      this.pending.delete(requestId)
    }
  }
}

export function createImprovementExtension(
  enabled: () => boolean,
  transport: ImprovementTransport
): InlineExtension {
  return {
    name: 'openpi-self-improvement',
    factory: (pi) => {
      pi.on('before_agent_start', (event) => {
        const active = pi.getActiveTools().filter((tool) => !TOOLS.includes(tool))
        pi.setActiveTools(enabled() ? [...active, ...TOOLS] : active)
        if (!enabled()) return
        return {
          systemPrompt: `${event.systemPrompt}\n\nThis is the OpenPi self-improvement control room. Use its read-only evidence tools progressively. You may create only pending, evidence-backed findings. Do not edit target code, change settings, or claim that an external result succeeded without an imported verification receipt.`,
        }
      })
      pi.registerTool(
        tool('openpi_improvement_status', 'Improvement status', Type.Object({}), () =>
          transport.request({ action: 'status' })
        )
      )
      pi.registerTool(
        tool(
          'openpi_search_improvement_evidence',
          'Search opted-in improvement evidence',
          Type.Object({
            projectPath: Type.String(),
            query: Type.String({ minLength: 1, maxLength: 300 }),
          }),
          (raw) =>
            transport.request({
              action: 'search',
              projectPath: stringValue(raw, 'projectPath'),
              query: stringValue(raw, 'query'),
            })
        )
      )
      pi.registerTool(
        tool(
          'openpi_open_improvement_evidence',
          'Open one immutable improvement evidence snapshot',
          Type.Object({ projectPath: Type.String(), uri: Type.String() }),
          (raw) =>
            transport.request({
              action: 'open',
              projectPath: stringValue(raw, 'projectPath'),
              uri: stringValue(raw, 'uri'),
            })
        )
      )
      pi.registerTool(
        tool(
          'openpi_create_improvement_finding',
          'Create one pending, evidence-backed improvement finding',
          Type.Object({
            projectPath: Type.String(),
            title: Type.String(),
            claim: Type.String(),
            reproduction: Type.String(),
            targetMetric: Type.String(),
            risk: Type.Union([Type.Literal('low'), Type.Literal('high')]),
            confidence: Type.Union([
              Type.Literal('low'),
              Type.Literal('medium'),
              Type.Literal('high'),
            ]),
            evidenceUris: Type.Array(Type.String(), { minItems: 1, maxItems: 20 }),
          }),
          (raw) => transport.request({ action: 'create', finding: findingValue(raw) })
        )
      )
    },
  }
}

function tool(
  name: string,
  label: string,
  parameters: ReturnType<typeof Type.Object>,
  execute: (raw: unknown) => Promise<string>
) {
  return {
    name,
    label,
    description: label,
    parameters,
    async execute(_id: string, raw: unknown) {
      if (!raw || typeof raw !== 'object')
        return {
          content: [{ type: 'text' as const, text: 'Invalid improvement tool input.' }],
          details: {},
        }
      try {
        return { content: [{ type: 'text' as const, text: await execute(raw) }], details: {} }
      } catch (error) {
        return {
          content: [
            { type: 'text' as const, text: `Improvement request failed: ${errorMessage(error)}` },
          ],
          details: {},
        }
      }
    },
  }
}

function findingValue(
  raw: unknown
): Extract<ImprovementControlRequest, { action: 'create' }>['finding'] {
  const value = raw as Record<string, unknown>
  return {
    projectPath: stringValue(value, 'projectPath'),
    title: stringValue(value, 'title'),
    claim: stringValue(value, 'claim'),
    reproduction: stringValue(value, 'reproduction'),
    targetMetric: stringValue(value, 'targetMetric'),
    risk: value.risk === 'high' ? 'high' : 'low',
    confidence:
      value.confidence === 'high' || value.confidence === 'medium' ? value.confidence : 'low',
    evidenceUris: Array.isArray(value.evidenceUris)
      ? value.evidenceUris.filter((item): item is string => typeof item === 'string').slice(0, 20)
      : [],
  }
}

function stringValue(raw: unknown, key: string): string {
  const value = raw && typeof raw === 'object' ? (raw as Record<string, unknown>)[key] : null
  return typeof value === 'string' ? value : ''
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
