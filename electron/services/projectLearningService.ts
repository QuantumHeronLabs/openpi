import type { ProjectHarnessProfile } from '../../src/lib/companion'
import {
  type EvidenceResolution,
  type MemoryKind,
  memoryKindForSignal,
  type ProjectLearningSnapshot,
  type ProjectMemory,
  type RecallMatch,
  type RunLearningSubmission,
} from '../../src/lib/projectLearning'
import type { RunStore } from '../runs/store'
import type { SessionIndexStore } from '../session/sessionIndex'
import type { CompanionStore } from './companionStore'
import { EvidenceResolver } from './evidenceResolver'
import type { ProjectLearningStore } from './projectLearningStore'
import { ProjectScopeResolver } from './projectScope'

export class ProjectLearningService {
  private readonly listeners = new Set<(projectPath: string) => void>()
  private readonly scopes = new ProjectScopeResolver()
  private readonly evidence: EvidenceResolver

  constructor(
    private readonly store: ProjectLearningStore,
    private readonly sessions: SessionIndexStore,
    private readonly companions: CompanionStore,
    private readonly resolveScopePath: (workspacePath: string) => string = (workspacePath) =>
      workspacePath,
    runs: () => RunStore | null
  ) {
    this.evidence = new EvidenceResolver(sessions, runs)
  }

  subscribe(listener: (projectPath: string) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  snapshot(projectPath: string): ProjectLearningSnapshot {
    const profile = this.profile(projectPath)
    const memories = this.store.listMemory(profile.projectId)
    const skills = this.store.listSkills(profile.projectId)
    const savedInsights = [
      ...this.sessions.listSavedInsights(profile.projectPath),
      ...(projectPath === profile.projectPath ? [] : this.sessions.listSavedInsights(projectPath)),
    ].filter(
      (item, index, items) => items.findIndex((candidate) => candidate.id === item.id) === index
    )
    return {
      projectId: profile.projectId,
      projectPath: profile.projectPath,
      memories,
      skills,
      savedInsights,
      summary: {
        pending:
          memories.filter((item) => item.status === 'pending').length +
          skills.filter((item) => item.status === 'pending').length,
        approved: memories.filter((item) => item.status === 'approved').length,
        stale: memories.filter((item) => item.status === 'stale').length,
      },
      policy: {
        revision: profile.revision,
        memoryPolicy: profile.memoryPolicy,
        contextSources: profile.contextSources,
      },
    }
  }

  promoteSignal(input: {
    workspacePath: string
    insightId: string
    kind: MemoryKind
    title: string
    body: string
    tags: string[]
  }): ProjectMemory {
    this.assertMutable(input.workspacePath)
    const profile = this.profile(input.workspacePath)
    const signal = this.sessions.getSavedInsight(input.insightId)
    if (!signal) throw new Error('Saved Pi Signal was not found in this project.')
    if (!this.sameProject(signal.workspacePath, input.workspacePath)) {
      throw new Error('Saved Pi Signal belongs to a different project.')
    }
    const memory = this.store.createMemory({
      projectId: profile.projectId,
      kind: input.kind,
      title: input.title,
      body: input.body,
      tags: input.tags,
      confidence: signal.confidence,
      evidenceUris: [`evidence://signal/${signal.id}/entry`],
      sourceSignalId: signal.id,
      sourceRunId: null,
    })
    this.publish(input.workspacePath)
    return memory
  }

  defaultsForSignal(
    workspacePath: string,
    insightId: string
  ): { kind: MemoryKind; title: string; body: string; tags: string[] } {
    const signal = this.sessions.getSavedInsight(insightId)
    if (!signal) throw new Error('Saved Pi Signal was not found in this project.')
    if (!this.sameProject(signal.workspacePath, workspacePath)) {
      throw new Error('Saved Pi Signal belongs to a different project.')
    }
    return {
      kind: memoryKindForSignal(signal.category),
      title: signal.title,
      body: signal.whyItMatters
        ? `${signal.explanation}\n\nWhy it matters: ${signal.whyItMatters}`
        : signal.explanation,
      tags: [signal.category],
    }
  }

  updateMemory(
    workspacePath: string,
    id: string,
    revision: number,
    patch: Parameters<ProjectLearningStore['updateMemory']>[3]
  ): ProjectMemory {
    this.assertMutable(workspacePath)
    const profile = this.profile(workspacePath)
    const memory = this.store.updateMemory(profile.projectId, id, revision, patch)
    this.publish(workspacePath)
    return memory
  }

  setMemoryStatus(
    workspacePath: string,
    id: string,
    revision: number,
    status: ProjectMemory['status'],
    reason?: string
  ): ProjectMemory {
    this.assertMutable(workspacePath)
    const profile = this.profile(workspacePath)
    const memory = this.store.setMemoryStatus(profile.projectId, id, revision, status, reason)
    this.publish(workspacePath)
    return memory
  }

  recall(
    workspacePath: string,
    query: string,
    kinds: readonly MemoryKind[],
    limit: number
  ): RecallMatch[] {
    this.assertLocal(workspacePath)
    const profile = this.profile(workspacePath)
    if (profile.memoryPolicy !== 'curated' || !profile.contextSources.includes('memory')) return []
    return this.store.search(profile.projectId, query, kinds, limit)
  }

  recallEnabled(workspacePath: string): boolean {
    if (!this.isLocal(workspacePath)) return false
    const profile = this.profile(workspacePath)
    return (
      profile.memoryPolicy === 'curated' &&
      profile.contextSources.includes('memory') &&
      this.store.listMemory(profile.projectId).some((item) => item.status === 'approved')
    )
  }

  resolveEvidence(workspacePath: string, uri: string): EvidenceResolution {
    this.assertLocal(workspacePath)
    return this.evidence.resolve(workspacePath, uri)
  }

  submitRunLearnings(
    workspacePath: string,
    submission: RunLearningSubmission,
    allowedEvidence: readonly string[]
  ): ProjectMemory[] {
    this.assertMutable(workspacePath)
    const profile = this.profile(workspacePath)
    const allowed = new Set(allowedEvidence)
    const memories = submission.proposals.map((proposal) => {
      if (!proposal.evidenceUris.every((uri) => allowed.has(uri))) {
        throw new Error('Learning proposal cited evidence outside the reviewed Run envelope.')
      }
      return this.store.createMemory({
        projectId: profile.projectId,
        kind: proposal.kind,
        title: proposal.title,
        body: proposal.body,
        tags: proposal.tags,
        confidence: proposal.confidence,
        evidenceUris: proposal.evidenceUris,
        sourceSignalId: null,
        sourceRunId: submission.runId,
      })
    })
    this.publish(workspacePath)
    return memories
  }

  private profile(projectPath: string): ProjectHarnessProfile {
    const scope = this.scopes.resolveWorkspace(this.resolveScopePath(projectPath))
    const existing = this.companions.findProfileByPath(scope.projectPath)
    return (
      existing ??
      this.companions.ensureProfile(
        scope.projectPath,
        scope.projectPath.split(/[\\/]/).filter(Boolean).at(-1) ?? scope.projectPath
      )
    )
  }

  private assertMutable(projectPath: string): void {
    this.assertLocal(projectPath)
    if (this.profile(projectPath).memoryPolicy === 'off')
      throw new Error('Project learning is off for this project.')
  }

  private assertLocal(projectPath: string): void {
    if (!this.isLocal(projectPath))
      throw new Error('Project learning is available for local projects only.')
  }

  private isLocal(projectPath: string): boolean {
    return !projectPath.startsWith('ssh://')
  }

  private sameProject(left: string, right: string): boolean {
    const leftScope = this.scopes.resolveWorkspace(this.resolveScopePath(left))
    const rightScope = this.scopes.resolveWorkspace(this.resolveScopePath(right))
    return leftScope.projectId === rightScope.projectId
  }

  private publish(projectPath: string): void {
    const canonicalPath = this.profile(projectPath).projectPath
    for (const listener of this.listeners) {
      listener(canonicalPath)
      if (canonicalPath !== projectPath) listener(projectPath)
    }
  }
}
