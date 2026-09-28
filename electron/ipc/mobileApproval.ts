import type { IpcMain } from 'electron'
import { IPC } from '../../src/lib/ipc'
import { mobileApprovalActionSchema, mobileApprovalItemSchema } from '../../src/lib/mobileApproval'
import type { MobileApprovalQueue } from '../mobile/approval'

interface MobileApprovalIpcDeps {
  ipcMain: IpcMain
  getQueue: () => MobileApprovalQueue | null
}

export function registerMobileApprovalIpc(deps: MobileApprovalIpcDeps): void {
  deps.ipcMain.handle(IPC.MOBILE_APPROVAL_LIST, () => {
    const queue = deps.getQueue()
    return (queue?.listPending() ?? []).map((item) => mobileApprovalItemSchema.parse(item))
  })
  deps.ipcMain.handle(IPC.MOBILE_APPROVAL_APPROVE, (_event, payload: unknown) => {
    const queue = deps.getQueue()
    if (!queue) throw new Error('Mobile approvals are unavailable.')
    const action = mobileApprovalActionSchema.parse(payload)
    return queue.approve(action.approvalId, action.operationHash)
  })
  deps.ipcMain.handle(IPC.MOBILE_APPROVAL_DENY, (_event, payload: unknown) => {
    const queue = deps.getQueue()
    if (!queue) throw new Error('Mobile approvals are unavailable.')
    const action = mobileApprovalActionSchema.parse(payload)
    return queue.deny(action.approvalId, action.operationHash)
  })
}
