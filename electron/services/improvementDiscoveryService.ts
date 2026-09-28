import { randomUUID } from 'node:crypto'
import type { ImprovementDiscovery } from '../../src/lib/improvement'
import type { SessionIndexStore } from '../session/sessionIndex'
import { signalExcerpt } from './improvementSources'
import type { ImprovementStore } from './improvementStore'
import type { ProjectScope, ProjectScopeResolver } from './projectScope'

export function captureSignalEvidence(
  store: ImprovementStore,
  sessions: SessionIndexStore,
  scopes: ProjectScopeResolver,
  insightId: string
) {
  const signal = sessions.getSavedInsight(insightId)
  if (!signal) throw new Error('Saved Signal is unavailable.')
  if (signal.workspacePath.startsWith('ssh://'))
    throw new Error('Self-improvement is available for local projects only.')
  const scope = scopes.resolveWorkspace(signal.workspacePath)
  const evidence = store.recordEvidence({
    uri: `evidence://signal/${encodeURIComponent(signal.id)}/entry`,
    projectId: scope.projectId,
    kind: 'signal',
    title: signal.title,
    excerpt: signalExcerpt(signal),
  })
  return { signal, scope, evidence }
}

export function queueDiscovery(
  store: ImprovementStore,
  scope: ProjectScope,
  source: ImprovementDiscovery['source'],
  evidenceUris: string[]
): ImprovementDiscovery {
  const settings = store.settings(scope.projectId, scope.projectPath)
  if (!settings.targetEligible)
    throw new Error('Enable this project for self-improvement before starting discovery.')
  let boundedUris = evidenceUris
  if (source === 'manual' && evidenceUris.length === 0) {
    const id = randomUUID()
    const evidence = store.recordEvidence({
      uri: `evidence://diagnostic/${id}/snapshot/manual-request`,
      projectId: scope.projectId,
      kind: 'diagnostic',
      title: 'Manual research request',
      excerpt: `The user requested self-improvement research for ${scope.projectPath}.`,
    })
    boundedUris = [evidence.uri]
  }
  const evidence = store.findEvidenceMany(boundedUris)
  if (
    evidence.length !== boundedUris.length ||
    evidence.some((item) => item.projectId !== scope.projectId)
  )
    throw new Error('Discovery evidence is unavailable or belongs to another project.')
  return store.discovery.queue({
    projectId: scope.projectId,
    projectPath: scope.projectPath,
    source,
    evidenceUris: boundedUris,
  })
}
