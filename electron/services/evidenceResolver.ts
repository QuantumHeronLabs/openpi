import fs from 'node:fs'
import type { EvidenceResolution } from '../../src/lib/projectLearning'
import type { RunStore } from '../runs/store'
import type { SessionIndexStore } from '../session/sessionIndex'
import { ProjectScopeResolver } from './projectScope'

const signalPattern = /^evidence:\/\/signal\/([0-9a-f-]{36})\/entry$/
const runPattern = /^evidence:\/\/run\/([0-9a-f-]{36})\/state\/(\d+)$/

/** Resolves evidence from the durable sources that own it, never a projected companion view. */
export class EvidenceResolver {
  private readonly scopes = new ProjectScopeResolver()

  constructor(
    private readonly sessions: SessionIndexStore,
    private readonly runs: () => RunStore | null
  ) {}

  resolve(workspacePath: string, uri: string): EvidenceResolution {
    const signal = signalPattern.exec(uri)
    if (signal) return this.resolveSignal(workspacePath, uri, signal[1] ?? '')
    const run = runPattern.exec(uri)
    if (run) return this.resolveRun(workspacePath, uri, run[1] ?? '', Number(run[2]))
    return unavailable(
      'signal',
      uri,
      'This evidence address is not supported by this OpenPi version.'
    )
  }

  private resolveSignal(workspacePath: string, uri: string, id: string): EvidenceResolution {
    const signal = this.sessions.getSavedInsight(id)
    if (!signal) return unavailable('signal', uri, 'The saved Pi Signal is no longer available.')
    if (!this.sameProject(workspacePath, signal.workspacePath))
      return unavailable('signal', uri, 'The saved Pi Signal belongs to a different project.')
    return {
      kind: 'signal',
      uri,
      availability: 'available',
      reason: null,
      title: signal.title,
      toolCallId: signal.toolCallId,
      sessionAvailable: Boolean(signal.sessionPath && fs.existsSync(signal.sessionPath)),
      evidence: signal.evidence,
    }
  }

  private resolveRun(
    workspacePath: string,
    uri: string,
    id: string,
    stateVersion: number
  ): EvidenceResolution {
    const event = this.runs()?.findEvent(id, stateVersion)
    if (!event) return unavailable('run', uri, 'The immutable Run event is no longer available.')
    const state = event.state
    const root = state.managedTask?.repositoryRoot ?? state.workspacePath
    if (!this.sameProject(workspacePath, root))
      return unavailable('run', uri, 'The Run evidence belongs to a different project.')
    const receipt = state.gitReceipt
    if (!receipt?.headSha || !receipt.diffHash || !state.managedTask?.approvedHeadSha)
      return unavailable('run', uri, 'The accepted Run receipt is missing from this stored event.')
    return {
      kind: 'run',
      uri,
      availability: 'available',
      reason: null,
      title: state.outcome?.summary ?? `Run event ${event.sequence}`,
      stateVersion: state.stateVersion,
      receipt: {
        headSha: receipt.headSha,
        diffHash: receipt.diffHash,
        approvedHeadSha: state.managedTask.approvedHeadSha,
      },
      checks: (state.outcome?.verification ?? []).map((check) => ({
        label: check.label,
        result: check.result,
        toolCallId: check.evidenceToolCallId ?? null,
      })),
      files: state.observedEvidence.changedFiles.slice(0, 80),
    }
  }

  private sameProject(left: string, right: string): boolean {
    return (
      this.scopes.resolveWorkspace(left).projectId === this.scopes.resolveWorkspace(right).projectId
    )
  }
}

function unavailable(kind: 'signal' | 'run', uri: string, reason: string): EvidenceResolution {
  if (kind === 'signal') {
    return {
      kind,
      uri,
      availability: 'unavailable',
      reason,
      title: null,
      toolCallId: null,
      sessionAvailable: false,
      evidence: [],
    }
  }
  return {
    kind,
    uri,
    availability: 'unavailable',
    reason,
    title: null,
    stateVersion: null,
    receipt: null,
    checks: [],
    files: [],
  }
}
