import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ProjectLearningStore } from '../electron/services/projectLearningStore'

const temporaryDirectories: string[] = []

function createStore(): ProjectLearningStore {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-learning-'))
  temporaryDirectories.push(directory)
  return new ProjectLearningStore(path.join(directory, 'learning.sqlite'))
}

function createMemory(store: ProjectLearningStore, projectId = 'project_alpha') {
  return store.createMemory({
    projectId,
    kind: 'convention',
    title: 'Keep project boundaries explicit',
    body: 'Renderer requests carry identifiers while Electron main owns project authority.',
    tags: ['architecture'],
    confidence: 'high',
    evidenceUris: ['evidence://signal/11111111-1111-4111-8111-111111111111/entry'],
    sourceSignalId: '11111111-1111-4111-8111-111111111111',
    sourceRunId: null,
  })
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true })
  }
})

describe('ProjectLearningStore authority and recall', () => {
  it('binds mutations to the requested project', () => {
    const store = createStore()
    const memory = createMemory(store)

    expect(() =>
      store.updateMemory('project_beta', memory.id, memory.revision, {
        title: 'Cross-project edit',
      })
    ).toThrow('Project memory no longer exists')
    expect(store.listMemory('project_alpha')[0]?.title).toBe('Keep project boundaries explicit')
    store.close()
  })

  it('removes approved memory from recall when an edit makes it pending', () => {
    const store = createStore()
    const created = createMemory(store)
    const approved = store.setMemoryStatus(
      created.projectId,
      created.id,
      created.revision,
      'approved'
    )

    expect(store.search(created.projectId, 'boundaries', [], 5)).toHaveLength(1)
    const edited = store.updateMemory(created.projectId, approved.id, approved.revision, {
      body: `${approved.body} Reapproval is required after edits.`,
    })

    expect(edited.status).toBe('pending')
    expect(store.search(created.projectId, 'boundaries', [], 5)).toEqual([])
    store.close()
  })

  it('keeps the complete recall response within the character budget', () => {
    const store = createStore()
    for (let index = 0; index < 5; index += 1) {
      const created = store.createMemory({
        projectId: 'project_alpha',
        kind: 'fact',
        title: `Shared boundary observation ${index}`,
        body: `boundary ${'detail '.repeat(220)}${index}`,
        tags: [`observation-${index}`],
        confidence: 'medium',
        evidenceUris: [`evidence://signal/11111111-1111-4111-8111-11111111111${index}/entry`],
        sourceSignalId: `11111111-1111-4111-8111-11111111111${index}`,
        sourceRunId: null,
      })
      store.setMemoryStatus(created.projectId, created.id, created.revision, 'approved')
    }

    const matches = store.search('project_alpha', 'boundary', [], 5)
    expect(matches.length).toBeGreaterThan(0)
    expect(JSON.stringify(matches).length).toBeLessThanOrEqual(6_000)
    store.close()
  })
})
