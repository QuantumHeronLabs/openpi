import { companionApi } from './companion'
import { eventsApi } from './events'
import { gitApi } from './git'
import { improvementApi } from './improvement'
import { launcherApi } from './launcher'
import { mobileAccessApi } from './mobileAccess'
import { mobileApprovalApi } from './mobileApproval'
import { projectLearningApi } from './projectLearning'
import { remoteApi } from './remote'
import { resourcesApi } from './resources'
import { runsApi } from './runs'
import { sessionApi } from './session'
import { terminalApi } from './terminal'

export const api = {
  ...sessionApi,
  ...terminalApi,
  ...gitApi,
  ...launcherApi,
  mobileAccess: mobileAccessApi,
  mobileApprovals: mobileApprovalApi,
  ...resourcesApi,
  ...projectLearningApi,
  ...improvementApi,
  ...remoteApi,
  ...runsApi,
  ...eventsApi,
  ...companionApi,
} as const
