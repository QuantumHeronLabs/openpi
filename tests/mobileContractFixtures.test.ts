import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { canonicalApprovalV2Challenge } from '../electron/mobile/approvalV2'
import { projectV2Response } from '../electron/mobile/gatewaySupport'
import { canonicalScopeUpgradeOffer } from '../electron/mobile/scopeUpgrade'
import { mobileV2FixtureSchema } from '../src/lib/mobile/fixtures'
import {
  MOBILE_GIT_MAX_COMMIT_CHANGES,
  mobileGitCommitReceiptSchema,
  mobileOperationalOverviewSchema,
  mobileV2RequestPayloadSchema,
} from '../src/lib/mobile/v2'

const FIXTURE_SHA256 = 'e820f6c9de0acbff8c7dbea296659079d352cae791446d6047d13786834b4b43'
const fixtureRaw = readFileSync(
  resolve(process.cwd(), 'tests/fixtures/mobile-v2/shared-fixture.json')
)
const fixture = mobileV2FixtureSchema.parse(JSON.parse(fixtureRaw.toString('utf8')))
const operationsFixtureRaw = readFileSync(
  resolve(process.cwd(), 'tests/fixtures/mobile-v2/operations-fixture.json')
)
const operationsFixture = mobileOperationalOverviewSchema.parse(
  JSON.parse(operationsFixtureRaw.toString('utf8'))
)

describe('shared mobile protocol fixture', () => {
  it('keeps the canonical fixture hash stable', () => {
    const canonical = fixtureRaw.toString('utf8').replace(/\r\n/g, '\n')
    expect(createHash('sha256').update(canonical).digest('hex')).toBe(FIXTURE_SHA256)
  })

  it('validates the same v2 projections consumed by Android', () => {
    expect(fixture.fixtureVersion).toBe(12)
    expect(fixture.project.executionKind).toBe('local')
    expect(fixture.project.workspaceCapabilities).toEqual([
      'tree',
      'search',
      'file.read',
      'file.save',
    ])
    expect(fixture.project.gitCapabilities).toEqual([
      'status',
      'diff',
      'stage',
      'unstage',
      'commit',
      'push',
    ])
    expect(fixture.thread.lifecycle).toBe('waiting_approval')
    expect(fixture.thread.actionContext?.actions).toEqual(['review'])
    expect(fixture.snapshot.authority).toBe('desktop_policy')
    expect(fixture.modelSelectionRequest).toMatchObject({
      threadId: fixture.snapshot.threadId,
      expectedEpoch: fixture.snapshot.epoch,
      expectedRevision: fixture.snapshot.revision,
      payload: {
        op: 'model.select',
        provider: fixture.snapshot.currentModel?.provider,
        modelId: fixture.snapshot.currentModel?.id,
      },
    })
    expect(fixture.modelSelectionReceipt).toMatchObject({
      accepted: true,
      kind: 'model_selection',
      status: 'applied',
      threadId: fixture.snapshot.threadId,
      epoch: fixture.snapshot.epoch,
      revision: fixture.snapshot.revision + 1,
      requested: {
        provider: fixture.snapshot.currentModel?.provider,
        id: fixture.snapshot.currentModel?.id,
      },
      applied: fixture.snapshot.currentModel,
      thinkingLevel: fixture.snapshot.thinkingLevel,
    })
    expect(fixture.overview.active).toHaveLength(1)
    expect(fixture.factory.items[0]?.candidates[0]?.reviewReady).toBe(true)
    expect(fixture.services.items[0]?.url).toMatch(/^https:\/\/.+\.ts\.net\//)
    expect(fixture.factoryRequest.payload).toEqual({ op: 'factory.list' })
    expect(fixture.servicesRequest.payload).toEqual({
      op: 'services.list',
      projectId: fixture.project.projectId,
    })
    expect(fixture.search.items).toHaveLength(2)
    const searchProject = fixture.search.items.find((item) => item.kind === 'project')
    if (!searchProject || searchProject.kind !== 'project')
      throw new Error('fixture search project drifted')
    expect(searchProject.project.workspaceCapabilities).toEqual([
      'tree',
      'search',
      'file.read',
      'file.save',
    ])
    expect(searchProject.project.gitCapabilities).toEqual([
      'status',
      'diff',
      'stage',
      'unstage',
      'commit',
      'push',
    ])
    expect(fixture.workspaceTree.items).toHaveLength(2)
    expect(fixture.workspaceTree.nextCursor).toMatch(/^[a-f0-9-]{36}$/)
    expect(fixture.workspaceSearch.nextCursor).toMatch(/^[a-f0-9-]{36}$/)
    expect(fixture.workspaceSearch.items[0]?.resource.resourceId).toBe(
      fixture.workspaceFileRead.resourceId
    )
    expect(Buffer.byteLength(fixture.workspaceFileRead.content, 'utf8')).toBeLessThanOrEqual(
      32 * 1024
    )
    expect(fixture.workspaceFileRead.eof).toBe(true)
    expect(fixture.workspaceFileSaveBegin.resourceId).toBe(fixture.workspaceFileRead.resourceId)
    expect(fixture.workspaceFileSaveChunk).toMatchObject({ receivedBytes: 44, nextSequence: 1 })
    expect(fixture.workspaceFileSaveCommit).toMatchObject({
      resourceId: fixture.workspaceFileRead.resourceId,
      finalHash: fixture.workspaceFileSaveBegin.finalHash,
      revision: fixture.workspaceFileSaveBegin.finalHash,
    })
    expect(fixture.workspaceFileSaveCancel).toEqual({
      uploadId: fixture.workspaceFileSaveBegin.uploadId,
      cancelled: true,
    })
    expect(fixture.gitStatus.area).toBe('unstaged')
    expect(fixture.gitStatus.items[0]?.changeId).toBe(fixture.gitDiff.changeId)
    expect(fixture.gitDiff.statusRevision).toBe(fixture.gitStatus.statusRevision)
    expect(createHash('sha256').update(fixture.gitDiff.diff, 'utf8').digest('hex')).toBe(
      fixture.gitDiff.diffHash
    )
    expect(fixture.gitStatusRequest.payload).toMatchObject({
      op: 'git.status',
      projectId: fixture.project.projectId,
      area: fixture.gitStatus.area,
    })
    expect(fixture.gitDiffRequest.payload).toMatchObject({
      op: 'git.diff',
      projectId: fixture.project.projectId,
      changeId: fixture.gitDiff.changeId,
      expectedStatusRevision: fixture.gitStatus.statusRevision,
    })
    expect(fixture.gitStage).toMatchObject({
      projectId: fixture.project.projectId,
      operation: 'stage',
      changeIds: [fixture.gitDiff.changeId],
    })
    expect(fixture.gitStageRequest.payload).toMatchObject({
      op: 'git.stage',
      projectId: fixture.project.projectId,
      changeIds: [fixture.gitDiff.changeId],
      expectedStatusRevision: fixture.gitStatus.statusRevision,
    })
    expect(fixture.gitUnstageRequest.payload).toMatchObject({
      op: 'git.unstage',
      projectId: fixture.project.projectId,
      expectedStatusRevision: fixture.gitStage.statusRevision,
    })
    expect(fixture.gitCommitPreview).toMatchObject({
      projectId: fixture.project.projectId,
      branch: fixture.gitStatus.branch,
      isDetached: false,
      statusRevision: fixture.gitStage.statusRevision,
      items: [{ changeId: fixture.gitDiff.changeId, displayPath: fixture.gitDiff.displayPath }],
    })
    expect(fixture.gitCommitPreviewRequest.payload).toMatchObject({
      op: 'git.commit.preview',
      projectId: fixture.project.projectId,
      expectedStatusRevision: fixture.gitCommitPreview.statusRevision,
    })
    expect(fixture.gitCommitRequest.payload).toMatchObject({
      op: 'git.commit',
      projectId: fixture.project.projectId,
      changeIds: [fixture.gitDiff.changeId],
      expectedStatusRevision: fixture.gitCommitPreview.statusRevision,
      expectedStagedSetDigest: fixture.gitCommitPreview.stagedSetDigest,
    })
    expect(fixture.gitCommitReceipt).toMatchObject({
      state: 'awaiting_approval',
      projectId: fixture.project.projectId,
    })
    if (fixture.gitCommitReceipt.state !== 'awaiting_approval')
      throw new Error('fixture commit receipt drifted')
    expect(fixture.gitCommitApprovalV2Challenge).toMatchObject({
      approvalId: fixture.gitCommitReceipt.approvalId,
      deviceId: fixture.authenticated.deviceId,
      projectId: fixture.project.projectId,
      threadId: null,
      surface: 'git_changes',
      origin: 'mobile',
      operationKind: 'git.commit',
    })
    expect(fixture.gitCommitReceiptRequest.payload).toMatchObject({
      op: 'git.commit.receipt',
      projectId: fixture.project.projectId,
      receiptId: fixture.gitCommitReceipt.receiptId,
    })
    expect(fixture.gitPushReceipt).toMatchObject({
      state: 'awaiting_approval',
      projectId: fixture.project.projectId,
      branch: fixture.gitStatus.branch,
    })
    if (fixture.gitPushReceipt.state !== 'awaiting_approval')
      throw new Error('fixture push receipt drifted')
    expect(fixture.gitPushApprovalV2Challenge).toMatchObject({
      approvalId: fixture.gitPushReceipt.approvalId,
      deviceId: fixture.authenticated.deviceId,
      projectId: fixture.project.projectId,
      threadId: null,
      surface: 'git_changes',
      origin: 'mobile',
      operationKind: 'git.push',
    })
    expect(fixture.gitPushRequest.payload).toMatchObject({
      op: 'git.push',
      projectId: fixture.project.projectId,
      expectedStatusRevision: fixture.gitCommitPreview.statusRevision,
    })
    expect(fixture.gitPushReceiptRequest.payload).toMatchObject({
      op: 'git.push.receipt',
      projectId: fixture.project.projectId,
      receiptId: fixture.gitPushReceipt.receiptId,
    })
    expect(fixture.gitStaleError.payload.code).toBe('stale_git')
    expect(fixture.operation.state).toBe('failed')
    expect(fixture.operation.threadId).toBe(fixture.thread.threadId)
    const createPayload = fixture.createRequest.payload
    expect(createPayload.op).toBe('thread.create')
    if (createPayload.op !== 'thread.create') throw new Error('fixture create request drifted')
    expect(createPayload.intent).toBe('run')
    expect(createPayload.initialPrompt).toBe('Run the verification suite.')
    expect(fixture.scopeUpgradeOffer.scopes).toEqual(['workspace:read', 'git:read', 'agent:tools'])
    expect(fixture.scopeUpgradeEnrollment.scopes).toEqual([
      'workspace:read',
      'git:read',
      'agent:tools',
    ])
    expect(fixture.scopeUpgradePending).toMatchObject({ kind: 'offer' })
    expect(fixture.authenticated.features).toEqual([
      'editor_grants_v1',
      'approval_v2',
      'factory_read_v1',
      'service_links_v1',
    ])
    expect(fixture.authenticated.scopes).toContain('workspace:write')
    expect(fixture.authenticated.scopes).toContain('git:stage')
    expect(fixture.authenticated.scopes).toContain('git:commit')
    expect(fixture.authenticated.scopes).toContain('git:push')
    expect(fixture.authenticated.scopes).toContain('approvals:v2')
    expect(fixture.authenticated.scopes).toContain('agent:tools')
    expect(fixture.clientAuth.clientFeatures).toEqual([
      'workspace_save_v1',
      'git_stage_v1',
      'git_commit_v1',
      'git_push_v1',
      'factory_read_v1',
      'service_links_v1',
    ])
    expect(fixture.approvalV2Challenge.operationKind).toBe('git.commit')
  })

  it('pins canonical signing bytes across Desktop and Android implementations', () => {
    expect(
      createHash('sha256')
        .update(canonicalScopeUpgradeOffer(fixture.scopeUpgradeOffer))
        .digest('hex')
    ).toBe(fixture.canonical.scopeUpgradeOfferSha256)
    expect(
      createHash('sha256')
        .update(canonicalApprovalV2Challenge(fixture.approvalV2Challenge))
        .digest('hex')
    ).toBe(fixture.canonical.approvalV2ChallengeSha256)
    expect(
      createHash('sha256')
        .update(canonicalApprovalV2Challenge(fixture.gitCommitApprovalV2Challenge))
        .digest('hex')
    ).toBe(fixture.canonical.gitCommitApprovalV2ChallengeSha256)
    expect(
      createHash('sha256')
        .update(canonicalApprovalV2Challenge(fixture.gitPushApprovalV2Challenge))
        .digest('hex')
    ).toBe(fixture.canonical.gitPushApprovalV2ChallengeSha256)
  })

  it('bounds exact mobile Git commit intent and keeps receipt states sanitized', () => {
    const commitPayload = fixture.gitCommitRequest.payload
    if (commitPayload.op !== 'git.commit') throw new Error('fixture commit request drifted')
    const changeId = commitPayload.changeIds[0]
    if (!changeId) throw new Error('fixture commit change IDs drifted')
    expect(
      mobileV2RequestPayloadSchema.safeParse({
        ...commitPayload,
        changeIds: [changeId, changeId],
      }).success
    ).toBe(false)
    const tooManyChangeIds = Array.from(
      { length: MOBILE_GIT_MAX_COMMIT_CHANGES + 1 },
      (_, index) => `99990000-0000-4000-8000-${index.toString(16).padStart(12, '0')}`
    )
    expect(
      mobileV2RequestPayloadSchema.safeParse({ ...commitPayload, changeIds: tooManyChangeIds })
        .success
    ).toBe(false)
    expect(
      mobileV2RequestPayloadSchema.safeParse({ ...commitPayload, absolutePath: 'C:\\private' })
        .success
    ).toBe(false)
    expect(
      mobileGitCommitReceiptSchema.safeParse({
        state: 'completed',
        receiptId: fixture.gitCommitReceipt.receiptId,
        projectId: fixture.project.projectId,
        statusRevision: fixture.gitCommitPreview.statusRevision,
        committedAt: '2026-08-05T13:02:00.000Z',
      }).success
    ).toBe(true)
    expect(
      mobileGitCommitReceiptSchema.safeParse({
        ...fixture.gitCommitReceipt,
        rawOutput: 'git commit output',
      }).success
    ).toBe(false)
  })

  it('strips every forbidden leakage class from a projected response', () => {
    const pollutedThread = Object.fromEntries(
      fixture.leakageTokens.map(({ category, token }) => [category, token])
    )
    const response = projectV2Response('cockpit.overview', {
      ...fixture.overview,
      active: [{ ...fixture.thread, ...pollutedThread }],
    })
    const serialized = JSON.stringify(response)
    for (const { token } of fixture.leakageTokens) expect(serialized).not.toContain(token)
  })

  it('keeps the operational projection fixture valid for Android consumers', () => {
    expect(operationsFixture.revision).toBe(4)
    expect(operationsFixture.projects[0]?.state).toBe('safe_to_continue')
    expect(operationsFixture.handoff.state).toBe('live')
    expect(operationsFixture.receipts[0]?.receiptId).toHaveLength(32)
  })

  it('never falls back to raw operational payloads', () => {
    const response = projectV2Response('operations.overview', {
      prompt: 'private prompt must not cross the boundary',
      absolutePath: 'C:\\private\\secret',
    }) as { handoff: { state: string }; projects: unknown[] }
    expect(response.handoff.state).toBe('stale')
    expect(response.projects).toHaveLength(0)
    expect(JSON.stringify(response)).not.toContain('private')
  })
})
