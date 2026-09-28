import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type {
  ImprovementCycle,
  ImprovementEvidence,
  ImprovementFinding,
} from '../../src/lib/improvement'
import { hashContent } from './improvementData'

const execFileAsync = promisify(execFile)

export async function cleanBaseline(projectPath: string): Promise<string> {
  try {
    const [head, status] = await Promise.all([
      execFileAsync('git', ['rev-parse', 'HEAD'], {
        cwd: projectPath,
        windowsHide: true,
        timeout: 10_000,
      }),
      execFileAsync('git', ['status', '--porcelain=v1'], {
        cwd: projectPath,
        windowsHide: true,
        timeout: 10_000,
      }),
    ])
    if (status.stdout.trim())
      throw new Error('The target repository is not clean. Commit or stash its changes first.')
    const sha = head.stdout.trim()
    if (!/^[a-f0-9]{7,64}$/i.test(sha))
      throw new Error('The target repository has no valid HEAD commit.')
    return sha
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause)
    throw new Error(`Cannot prepare an isolated candidate: ${message.slice(0, 500)}`)
  }
}

export function evidenceBundleHash(
  finding: ImprovementFinding,
  baselineSha: string,
  evidence: readonly ImprovementEvidence[]
): string {
  return hashContent(
    JSON.stringify({
      finding: { id: finding.id, revision: finding.revision, contentHash: finding.contentHash },
      baselineSha,
      evidence: evidence.map((item) => ({ uri: item.uri, contentHash: item.contentHash })),
    })
  )
}

export function handoffPrompt(
  finding: ImprovementFinding,
  cycle: ImprovementCycle,
  evidence: readonly ImprovementEvidence[]
): string {
  const citations = evidence
    .map((item) => `- ${item.title}: ${item.uri}\n  ${item.excerpt}`)
    .join('\n')
  return [
    'You are preparing an isolated, reviewable improvement candidate.',
    `Target: ${finding.projectPath}`,
    `Baseline: ${cycle.baselineSha}`,
    `Finding: ${finding.claim}`,
    `Reproduction: ${finding.reproduction || 'Not supplied.'}`,
    `Success metric: ${finding.targetMetric || 'Not supplied.'}`,
    'Do not modify the stable checkout. Work only in an isolated candidate clone.',
    'Return a bounded diff, exact verification receipts, and an explanation of any remaining risk.',
    'Evidence snapshots:',
    citations,
  ].join('\n\n')
}
