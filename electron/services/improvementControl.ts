import type { ImprovementControlRequest } from '../../src/lib/improvement'
import type { ImprovementService } from './improvementService'

export function handleImprovementControlRequest(
  service: ImprovementService,
  request: ImprovementControlRequest
): string {
  if (request.action === 'status') return statusText(service)
  if (request.action === 'search') {
    providerSetting(service, request.projectPath)
    return searchText(service, request.query, request.projectPath)
  }
  if (request.action === 'open') {
    const setting = providerSetting(service, request.projectPath)
    return evidenceText(service, request.uri, setting.projectId)
  }
  providerSetting(service, request.finding.projectPath)
  const finding = service.createFinding(request.finding)
  return `Created pending finding ${finding.id}. It still requires human review before any candidate cycle.`
}

function providerSetting(service: ImprovementService, projectPath: string) {
  const setting = service.snapshot().settings.find((item) => item.projectPath === projectPath)
  if (!setting?.targetEligible) throw new Error('This project is not enabled for self-improvement.')
  if (!setting.allowProviderExcerpts)
    throw new Error('This project has not allowed provider excerpts.')
  return setting
}

function statusText(service: ImprovementService): string {
  const snapshot = service.snapshot()
  const projects = snapshot.settings
    .filter((setting) => setting.targetEligible)
    .map(
      (setting) =>
        `- ${setting.projectPath} (${setting.allowProviderExcerpts ? 'provider excerpts allowed' : 'local only'})`
    )
  return [
    `Findings: ${snapshot.pendingCount} pending. Discovery: ${snapshot.queuedDiscoveryCount} queued. Candidate cycles: ${snapshot.activeCount} active.`,
    projects.length ? `Eligible projects:\n${projects.join('\n')}` : 'No project has opted in yet.',
  ].join('\n\n')
}

function searchText(service: ImprovementService, query: string, projectPath: string): string {
  const matches = service.searchEvidence(query, projectPath).slice(0, 20)
  if (!matches.length) return 'No matching opted-in evidence snapshots were found.'
  return matches
    .map((item) => `- ${item.title}\n  ${item.uri}\n  ${item.excerpt.slice(0, 1_500)}`)
    .join('\n')
    .slice(0, 30_000)
}

function evidenceText(service: ImprovementService, uri: string, projectId: string): string {
  const result = service.openEvidence(uri)
  if (result.status === 'unavailable') return `Evidence unavailable: ${result.reason}`
  if (result.evidence.projectId !== projectId)
    throw new Error('Evidence belongs to a different project.')
  return `${result.evidence.title}\n${result.evidence.excerpt}\nEvidence: ${result.evidence.uri}`
}
