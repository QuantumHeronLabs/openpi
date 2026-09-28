import fs from 'node:fs'
import type {
  ImprovementCycle,
  ImprovementDiscovery,
  ImprovementFinding,
  ImprovementFindingStatus,
  ImprovementHandoff,
  ImprovementSettings,
  ImprovementSnapshot,
  ResearchSnapshot,
} from '../../src/lib/improvement'
import {
  type ModelPreference,
  readModelPreference,
  SELF_IMPROVEMENT_MODEL_PREFERENCE_KEY,
} from '../session/modelPreference'
import type { SessionIndexStore } from '../session/sessionIndex'
import { checkCodexReadiness } from './codexReadiness'
import { cleanBaseline, evidenceBundleHash, handoffPrompt } from './improvementCandidate'
import { captureSignalEvidence, queueDiscovery } from './improvementDiscoveryService'
import { importResearchSnapshot } from './improvementResearchService'
import { comparablePath, resolveImprovementEvidence } from './improvementSources'
import type { ImprovementStore } from './improvementStore'
import { ProjectScopeResolver } from './projectScope'

export class ImprovementService {
  private readonly scopes = new ProjectScopeResolver()
  private readonly listeners = new Set<() => void>()

  constructor(
    private readonly store: ImprovementStore,
    private readonly sessions: SessionIndexStore,
    private readonly controlWorkspace: string,
    private readonly startSession: (
      cwd: string,
      sessionFile?: string,
      preferredModel?: ModelPreference,
      improvementControl?: boolean
    ) => Promise<void>,
    private readonly activeSessionPath: () => string | null
  ) {}

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  snapshot(): ImprovementSnapshot {
    const findings = this.store.listFindings()
    const cycles = this.store.listCycles()
    const discovery = this.store.discovery.list()
    const research = this.store.research.list()
    const settings = this.sessions
      .listWorkspaces()
      .filter((workspace) => !workspace.path.startsWith('ssh://'))
      .map((workspace) => {
        const scope = this.scopes.resolveWorkspace(workspace.path)
        return this.store.settings(scope.projectId, scope.projectPath)
      })
    return {
      controlSessionPath: this.store.controlSessionPath(),
      findings,
      cycles,
      discovery,
      research,
      settings,
      pendingCount: findings.filter((finding) => finding.status === 'pending').length,
      activeCount: cycles.filter((cycle) =>
        ['running', 'evaluating', 'staged'].includes(cycle.status)
      ).length,
      queuedDiscoveryCount: discovery.filter((item) => item.status === 'queued').length,
    }
  }

  async openControlRoom(): Promise<void> {
    fs.mkdirSync(this.controlWorkspace, { recursive: true })
    const saved = this.store.controlSessionPath()
    const preferredModel =
      readModelPreference(this.sessions, SELF_IMPROVEMENT_MODEL_PREFERENCE_KEY) ??
      readModelPreference(this.sessions)
    if (saved && fs.existsSync(saved)) {
      await this.startSession(this.controlWorkspace, saved, preferredModel ?? undefined, true)
      return
    }
    await this.startSession(this.controlWorkspace, undefined, preferredModel ?? undefined, true)
    const sessionPath = this.activeSessionPath()
    if (!sessionPath) throw new Error('OpenPi could not create the self-improvement chat.')
    this.store.setControlSessionPath(sessionPath)
    this.publish()
  }

  updateSettings(
    projectPath: string,
    expectedRevision: number | undefined,
    patch: Partial<
      Pick<ImprovementSettings, 'allowProviderExcerpts' | 'targetEligible' | 'analysisBudgetPerDay'>
    >
  ): ImprovementSettings {
    const scope = this.localScope(projectPath)
    const next = this.store.updateSettings(
      scope.projectId,
      scope.projectPath,
      expectedRevision,
      patch
    )
    this.publish()
    return next
  }

  createFinding(
    input: Omit<
      ImprovementFinding,
      | 'id'
      | 'projectId'
      | 'status'
      | 'contentHash'
      | 'revision'
      | 'rejectionReason'
      | 'createdAt'
      | 'updatedAt'
    >
  ): ImprovementFinding {
    const scope = this.localScope(input.projectPath)
    const settings = this.store.settings(scope.projectId, scope.projectPath)
    if (!settings.targetEligible)
      throw new Error('Enable this project for self-improvement before creating a finding.')
    const finding = this.store.createFinding({
      ...input,
      projectId: scope.projectId,
      projectPath: scope.projectPath,
    })
    this.publish()
    return finding
  }

  captureSignal(insightId: string): ImprovementFinding {
    const { signal, scope, evidence } = captureSignalEvidence(
      this.store,
      this.sessions,
      this.scopes,
      insightId
    )
    queueDiscovery(this.store, scope, 'signal', [evidence.uri])
    const finding = this.createFinding({
      projectPath: scope.projectPath,
      title: `Review: ${signal.title}`.slice(0, 160),
      claim: signal.explanation,
      reproduction: signal.whyItMatters ?? '',
      targetMetric: 'Define an acceptance check that prevents the observed regression.',
      risk: signal.category === 'risk' ? 'high' : 'low',
      confidence: signal.confidence,
      evidenceUris: [evidence.uri],
    })
    this.publish()
    return finding
  }

  queueSignal(insightId: string): ImprovementDiscovery {
    const { scope, evidence } = captureSignalEvidence(
      this.store,
      this.sessions,
      this.scopes,
      insightId
    )
    const item = queueDiscovery(this.store, scope, 'signal', [evidence.uri])
    this.publish()
    return item
  }

  queueDiscovery(
    projectPath: string,
    source: Exclude<ImprovementDiscovery['source'], 'signal'>,
    evidenceUris: string[]
  ): ImprovementDiscovery {
    const scope = this.localScope(projectPath)
    const item = queueDiscovery(this.store, scope, source, evidenceUris)
    this.publish()
    return item
  }

  setDiscoveryStatus(
    id: string,
    expectedRevision: number,
    status: 'reviewed' | 'dismissed'
  ): ImprovementDiscovery {
    const item = this.store.discovery.setStatus(id, expectedRevision, status)
    this.publish()
    return item
  }

  importResearch(
    projectPath: string,
    input: Pick<ResearchSnapshot, 'url' | 'title' | 'excerpt'>
  ): ResearchSnapshot {
    const snapshot = importResearchSnapshot(this.store, this.localScope(projectPath), input)
    this.publish()
    return snapshot
  }

  setFindingStatus(
    id: string,
    expectedRevision: number,
    status: ImprovementFindingStatus,
    rejectionReason?: string
  ): ImprovementFinding {
    const finding = this.store.setFindingStatus(id, expectedRevision, status, rejectionReason)
    this.publish()
    return finding
  }

  searchEvidence(query: string, projectPath?: string) {
    const scope = projectPath ? this.localScope(projectPath) : null
    return this.store.searchEvidence(query, scope?.projectId)
  }

  openEvidence(uri: string) {
    return resolveImprovementEvidence(this.store, this.sessions, uri)
  }

  isControlSession(sessionPath: string | null): boolean {
    const saved = this.store.controlSessionPath()
    return Boolean(sessionPath && saved && comparablePath(sessionPath) === comparablePath(saved))
  }

  isControlWorkspace(workspacePath: string | null): boolean {
    return (
      workspacePath !== null &&
      comparablePath(workspacePath) === comparablePath(this.controlWorkspace)
    )
  }

  codexReadiness() {
    return checkCodexReadiness()
  }

  async prepareCycle(
    findingId: string,
    expectedFindingRevision: number,
    executor: ImprovementCycle['executor']
  ): Promise<ImprovementHandoff> {
    const finding = this.store.findFinding(findingId)
    if (!finding) throw new Error('Improvement finding no longer exists.')
    if (finding.revision !== expectedFindingRevision)
      throw new Error('Improvement finding changed in another view. Refresh and try again.')
    if (finding.status !== 'accepted')
      throw new Error('Accept the finding before preparing a candidate cycle.')
    const settings = this.store.settings(finding.projectId, finding.projectPath)
    if (!settings.targetEligible)
      throw new Error(
        'Enable this project for self-improvement before preparing a candidate cycle.'
      )
    if (!settings.allowProviderExcerpts)
      throw new Error('Allow model excerpts for this project before exporting evidence to Codex.')
    const evidence = this.store.findEvidenceMany(finding.evidenceUris)
    if (evidence.length !== finding.evidenceUris.length)
      throw new Error('One or more cited evidence snapshots are unavailable.')
    const baselineSha = await cleanBaseline(finding.projectPath)
    const manifestHash = evidenceBundleHash(finding, baselineSha, evidence)
    const cycle = this.store.createCycle({
      findingId: finding.id,
      findingRevision: finding.revision,
      projectId: finding.projectId,
      projectPath: finding.projectPath,
      baselineSha,
      evidenceBundleHash: manifestHash,
      executor,
    })
    const handoff: ImprovementHandoff = {
      cycle,
      finding,
      evidence,
      manifestHash,
      prompt: handoffPrompt(finding, cycle, evidence),
    }
    this.publish()
    return handoff
  }

  handoffForCycle(cycleId: string): ImprovementHandoff {
    const cycle = this.store.findCycle(cycleId)
    if (!cycle) throw new Error('Improvement cycle no longer exists.')
    const finding = this.store.findFindingRevision(cycle.findingId, cycle.findingRevision)
    if (!finding) throw new Error('The reviewed finding snapshot is unavailable.')
    const evidence = this.store.findEvidenceMany(finding.evidenceUris)
    if (evidence.length !== finding.evidenceUris.length)
      throw new Error('One or more cited evidence snapshots are unavailable.')
    const manifestHash = evidenceBundleHash(finding, cycle.baselineSha, evidence)
    if (manifestHash !== cycle.evidenceBundleHash)
      throw new Error('The evidence bundle no longer matches this cycle receipt.')
    return {
      cycle,
      finding,
      evidence,
      manifestHash,
      prompt: handoffPrompt(finding, cycle, evidence),
    }
  }

  private localScope(projectPath: string) {
    if (projectPath.startsWith('ssh://'))
      throw new Error('Self-improvement is available for local projects only.')
    return this.scopes.resolveWorkspace(projectPath)
  }

  private publish(): void {
    for (const listener of this.listeners) listener()
  }
}
