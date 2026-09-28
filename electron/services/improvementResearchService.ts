import type { ResearchSnapshot } from '../../src/lib/improvement'
import { queueDiscovery } from './improvementDiscoveryService'
import type { ImprovementStore } from './improvementStore'
import type { ProjectScope } from './projectScope'

export function importResearchSnapshot(
  store: ImprovementStore,
  scope: ProjectScope,
  input: Pick<ResearchSnapshot, 'url' | 'title' | 'excerpt'>
): ResearchSnapshot {
  const settings = store.settings(scope.projectId, scope.projectPath)
  if (!settings.targetEligible)
    throw new Error('Enable this project for self-improvement before importing research.')
  const protocol = new URL(input.url).protocol
  if (protocol !== 'https:' && protocol !== 'http:')
    throw new Error('Research citations must use an HTTP or HTTPS URL.')
  const snapshot = store.research.record({
    ...input,
    projectId: scope.projectId,
    projectPath: scope.projectPath,
  })
  store.recordEvidence({
    uri: snapshot.evidenceUri,
    projectId: scope.projectId,
    kind: 'research',
    title: snapshot.title,
    excerpt: snapshot.excerpt,
  })
  queueDiscovery(store, scope, 'research', [snapshot.evidenceUri])
  return snapshot
}
