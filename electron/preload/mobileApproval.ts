import { ipcRenderer } from 'electron'
import { IPC } from '../../src/lib/ipc'
import type { MobileApprovalAction, MobileApprovalItem } from '../../src/lib/mobileApproval'

export const mobileApprovalApi = {
  list: (): Promise<MobileApprovalItem[]> => ipcRenderer.invoke(IPC.MOBILE_APPROVAL_LIST),
  approve: (action: MobileApprovalAction): Promise<boolean> =>
    ipcRenderer.invoke(IPC.MOBILE_APPROVAL_APPROVE, action),
  deny: (action: MobileApprovalAction): Promise<boolean> =>
    ipcRenderer.invoke(IPC.MOBILE_APPROVAL_DENY, action),
} as const
