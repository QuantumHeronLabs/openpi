import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ImprovementService } from '../electron/services/improvementService'
import { ImprovementStore } from '../electron/services/improvementStore'
import type { SessionIndexStore } from '../electron/session/sessionIndex'
import { projectIdForPath } from '../src/lib/companion'
import type { SavedInsight } from '../src/lib/insights'

const directories: string[] = []
const stores: ImprovementStore[] = []

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-improvement-service-'))
  directories.push(root)
  execFileSync('git', ['init'], { cwd: root })
  execFileSync('git', ['config', 'user.email', 'openpi@example.test'], { cwd: root })
  execFileSync('git', ['config', 'user.name', 'OpenPi Test'], { cwd: root })
  fs.writeFileSync(path.join(root, 'README.md'), '# Test\n')
  execFileSync('git', ['add', 'README.md'], { cwd: root })
  execFileSync('git', ['commit', '-m', 'initial'], { cwd: root })
  const stateRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-improvement-state-'))
  directories.push(stateRoot)
  const store = new ImprovementStore(path.join(stateRoot, 'openpi-improvement.sqlite'))
  stores.push(store)
  const savedSignals = new Map<string, SavedInsight>()
  const sessions = {
    getSavedInsight: (id: string) => savedSignals.get(id) ?? null,
  } as SessionIndexStore
  const service = new ImprovementService(
    store,
    sessions,
    path.join(root, 'control'),
    async () => undefined,
    () => null
  )
  return { root, store, service, savedSignals }
}

afterEach(() => {
  for (const store of stores.splice(0)) store.close()
  for (const directory of directories.splice(0))
    fs.rmSync(directory, { recursive: true, force: true })
})

describe('ImprovementService', () => {
  it('requires explicit provider consent and creates an idempotent clean-baseline handoff', async () => {
    const { root, store, service } = setup()
    const projectId = projectIdForPath(root)
    const evidence = store.recordEvidence({
      uri: 'evidence://session/test/entry/test/snapshot/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      projectId,
      kind: 'session',
      title: 'Observed regression',
      excerpt: 'The archive confirmation loses keyboard focus after the backdrop renders.',
    })
    const initial = store.settings(projectId, root)
    service.updateSettings(root, initial.revision, { targetEligible: true })
    const finding = service.createFinding({
      projectPath: root,
      title: 'Keep archive confirmation focused',
      claim: 'The archive confirmation must remain accessible after its overlay appears.',
      reproduction: 'Open archive, then press Tab and Escape.',
      targetMetric: 'Keyboard focus stays in the confirmation dialog.',
      risk: 'low',
      confidence: 'high',
      evidenceUris: [evidence.uri],
    })
    const accepted = service.setFindingStatus(finding.id, finding.revision, 'accepted')

    await expect(service.prepareCycle(accepted.id, accepted.revision, 'external')).rejects.toThrow(
      /Allow model excerpts/
    )

    const blockedSettings = store.settings(projectId, root)
    service.updateSettings(root, blockedSettings.revision, { allowProviderExcerpts: true })
    const first = await service.prepareCycle(accepted.id, accepted.revision, 'external')
    const second = await service.prepareCycle(accepted.id, accepted.revision, 'external')

    expect(first.cycle.id).toBe(second.cycle.id)
    expect(first.cycle.status).toBe('queued')
    expect(first.prompt).toContain(evidence.uri)
    expect(first.prompt).toContain('Do not modify the stable checkout.')
    expect(service.handoffForCycle(first.cycle.id).manifestHash).toBe(first.manifestHash)
  })

  it('turns an explicitly marked saved Signal into a pending finding', () => {
    const { root, store, service, savedSignals } = setup()
    const projectId = projectIdForPath(root)
    const initial = store.settings(projectId, root)
    service.updateSettings(root, initial.revision, { targetEligible: true })
    savedSignals.set('signal-1', {
      id: 'signal-1',
      workspacePath: root,
      sessionPath: 'session.jsonl',
      toolCallId: 'call-1',
      createdAt: new Date().toISOString(),
      category: 'architecture',
      title: 'Archive dialog ownership',
      explanation: 'The archive confirmation must stay owned by the shared controller.',
      whyItMatters: 'A split archive path can strand the active session.',
      evidence: [{ type: 'file', path: 'electron/session/archiveIpc.ts' }],
      confidence: 'high',
      basis: 'observed',
      knowledgeCandidate: true,
    })

    const finding = service.captureSignal('signal-1')

    expect(finding.status).toBe('pending')
    expect(finding.evidenceUris[0]).toBe('evidence://signal/signal-1/entry')
    expect(service.openEvidence(finding.evidenceUris[0] ?? '')).toMatchObject({
      status: 'available',
      evidence: { excerpt: expect.stringContaining('shared controller') },
    })
    savedSignals.delete('signal-1')
    expect(service.openEvidence(finding.evidenceUris[0] ?? '')).toMatchObject({
      status: 'unavailable',
      reason: expect.stringContaining('no longer available'),
    })
  })

  it('queues opted-in Signals without starting a session or creating a finding', () => {
    const { root, store, service, savedSignals } = setup()
    const projectId = projectIdForPath(root)
    const initial = store.settings(projectId, root)
    service.updateSettings(root, initial.revision, { targetEligible: true })
    savedSignals.set('signal-queue', {
      id: 'signal-queue',
      workspacePath: root,
      sessionPath: 'session.jsonl',
      toolCallId: 'call-queue',
      createdAt: new Date().toISOString(),
      category: 'risk',
      title: 'Repeated worker failure',
      explanation: 'The worker stopped before producing a verified receipt.',
      evidence: [{ type: 'command', command: 'npm test', description: 'Observed failed check' }],
      confidence: 'medium',
      basis: 'observed',
      knowledgeCandidate: false,
    })

    const item = service.queueSignal('signal-queue')

    expect(item.status).toBe('queued')
    expect(item.evidenceUris).toEqual(['evidence://signal/signal-queue/entry'])
    expect(store.listFindings()).toHaveLength(0)
  })

  it('imports immutable untrusted research and queues it for review', () => {
    const { root, store, service } = setup()
    const projectId = projectIdForPath(root)
    const initial = store.settings(projectId, root)
    service.updateSettings(root, initial.revision, { targetEligible: true })
    const input = {
      url: 'https://example.test/harness-research',
      title: 'Harness research',
      excerpt: 'Candidate evaluation must use a fixed acceptance suite.',
    }

    const first = service.importResearch(root, input)
    const duplicate = service.importResearch(root, input)

    expect(duplicate.id).toBe(first.id)
    expect(first.evidenceUri).toMatch(/^evidence:\/\/research\//)
    expect(service.openEvidence(first.evidenceUri)).toMatchObject({
      status: 'available',
      evidence: { kind: 'research', excerpt: input.excerpt },
    })
    expect(store.discovery.list()).toMatchObject([
      { source: 'research', status: 'queued', evidenceUris: [first.evidenceUri] },
    ])
    expect(() => service.importResearch(root, { ...input, url: 'file:///C:/secrets.txt' })).toThrow(
      /HTTP/
    )
  })
})
