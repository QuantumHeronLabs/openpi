import type { MobileGitCommitReceipt, MobileV2RequestPayload } from '../../src/lib/mobile/v2'
import type { MobileApprovalV2Broker } from './approvalBroker'
import type { MobileGitCommitRegistry } from './gitCommitStore'
import type { PreparedGitProject } from './gitReads'
import type { MobileGitSnapshots } from './gitSnapshot'
import type { MobileGitStore } from './gitStore'
import type { MobileDevice } from './store'

export type CommitPayload = Extract<MobileV2RequestPayload, { op: `git.commit${string}` }>
export type CommitRequest = Extract<CommitPayload, { op: 'git.commit' }>

export type MobileGitCommitRecovery =
  | { kind: 'none' }
  | { kind: 'response'; payload: MobileGitCommitReceipt }
  | { kind: 'in_progress' }
  | { kind: 'unknown' }

export interface MobileGitCommitAuthority {
  getDevice(deviceId: string): MobileDevice | null
  getApprovalBroker(): MobileApprovalV2Broker | null
  prepare(
    device: MobileDevice,
    projectId: string,
    requiredScope: 'git:commit'
  ): Promise<PreparedGitProject>
  prepareForLock(
    device: MobileDevice,
    projectId: string,
    expected: PreparedGitProject,
    requiredScope: 'git:commit'
  ): Promise<PreparedGitProject>
  snapshots: MobileGitSnapshots
  store: MobileGitStore
  receipts: MobileGitCommitRegistry
}
