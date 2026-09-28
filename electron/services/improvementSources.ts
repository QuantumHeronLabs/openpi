import path from 'node:path'
import type { ImprovementEvidenceResolution } from '../../src/lib/improvement'
import type { SavedInsight } from '../../src/lib/insights'
import type { SessionIndexStore } from '../session/sessionIndex'
import { hashContent } from './improvementData'
import type { ImprovementStore } from './improvementStore'
import type { ProjectScopeResolver } from './projectScope'

export function signalExcerpt(signal: SavedInsight): string {
  return [signal.explanation, signal.whyItMatters].filter(Boolean).join('\n\n').slice(0, 1_500)
}

export function signalIdFromUri(uri: string): string | null {
  const match = /^evidence:\/\/signal\/([^/]+)\/entry$/.exec(uri)
  if (!match?.[1]) return null
  try {
    return decodeURIComponent(match[1])
  } catch {
    return null
  }
}

export function comparablePath(value: string): string {
  const resolved = path.resolve(value)
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved
}

export function recordSessionEvidence(
  store: ImprovementStore,
  scopes: ProjectScopeResolver,
  projectPath: string,
  sessionPath: string,
  entryId: string,
  title: string,
  excerpt: string
) {
  const scope = scopes.resolveWorkspace(projectPath)
  const contentHash = hashContent(excerpt)
  return store.recordEvidence({
    uri: `evidence://session/${encodeURIComponent(sessionPath)}/entry/${encodeURIComponent(entryId)}/snapshot/${contentHash}`,
    projectId: scope.projectId,
    kind: 'session',
    title,
    excerpt: excerpt.slice(0, 1_500),
  })
}

export function resolveImprovementEvidence(
  store: ImprovementStore,
  sessions: SessionIndexStore,
  uri: string
): ImprovementEvidenceResolution {
  const evidence = store.findEvidence(uri)
  if (!evidence) return { status: 'unavailable', reason: 'This evidence snapshot is unavailable.' }
  const signalId = signalIdFromUri(uri)
  if (!signalId) return { status: 'available', evidence }
  const signal = sessions.getSavedInsight(signalId)
  if (!signal)
    return { status: 'unavailable', reason: 'The saved Signal source is no longer available.' }
  const currentHash = hashContent(`${uri}\n${signalExcerpt(signal)}`)
  if (currentHash !== evidence.contentHash)
    return {
      status: 'unavailable',
      reason: 'The saved Signal changed after this evidence snapshot was captured.',
    }
  return { status: 'available', evidence }
}
