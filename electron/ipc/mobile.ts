import type { IpcMain } from 'electron'
import { IPC } from '../../src/lib/ipc'
import {
  mobileAccessEditorGrantSchema,
  mobileAccessEditorResetSchema,
  mobileAccessPairingRequestSchema,
  mobileAccessPairingSchema,
  mobileAccessStatusSchema,
} from '../../src/lib/mobileAccess'
import type { MobileAccessApi } from '../mobile/access'

interface MobileIpcDeps {
  ipcMain: IpcMain
  getMobileAccess: () => MobileAccessApi | null
}

export function registerMobileAccessIpc(deps: MobileIpcDeps): void {
  deps.ipcMain.handle(IPC.MOBILE_ACCESS_STATUS, () => {
    const service = deps.getMobileAccess()
    if (!service) throw new Error('Mobile Access is unavailable.')
    return mobileAccessStatusSchema.parse(service.status())
  })
  deps.ipcMain.handle(IPC.MOBILE_ACCESS_SET, async (_event, payload: unknown) => {
    const service = deps.getMobileAccess()
    if (!service) throw new Error('Mobile Access is unavailable.')
    return mobileAccessStatusSchema.parse(await service.setSettings(payload))
  })
  deps.ipcMain.handle(IPC.MOBILE_ACCESS_PAIR, async (_event, payload: unknown) => {
    const service = deps.getMobileAccess()
    if (!service) throw new Error('Mobile Access is unavailable.')
    const request = mobileAccessPairingRequestSchema.parse(payload ?? {})
    return mobileAccessPairingSchema.parse(await service.createPairing(request.version))
  })
  deps.ipcMain.handle(IPC.MOBILE_ACCESS_REVOKE, (_event, payload: unknown) => {
    const service = deps.getMobileAccess()
    if (!service) throw new Error('Mobile Access is unavailable.')
    return mobileAccessStatusSchema.parse(service.revoke(payload))
  })
  deps.ipcMain.handle(IPC.MOBILE_ACCESS_EDITOR_GRANT, async (_event, payload: unknown) => {
    const service = deps.getMobileAccess()
    if (!service) throw new Error('Mobile Access is unavailable.')
    const grant = mobileAccessEditorGrantSchema.parse(payload)
    return mobileAccessStatusSchema.parse(await service.issueEditorGrant(grant))
  })
  deps.ipcMain.handle(IPC.MOBILE_ACCESS_EDITOR_REMOVE, (_event, payload: unknown) => {
    const service = deps.getMobileAccess()
    if (!service) throw new Error('Mobile Access is unavailable.')
    const request = mobileAccessEditorResetSchema.parse(payload)
    return mobileAccessStatusSchema.parse(service.removeEditorGrant(request))
  })
  deps.ipcMain.handle(IPC.MOBILE_ACCESS_EDITOR_RESET, (_event, payload: unknown) => {
    const service = deps.getMobileAccess()
    if (!service) throw new Error('Mobile Access is unavailable.')
    const request = mobileAccessEditorResetSchema.parse(payload)
    return mobileAccessStatusSchema.parse(service.resetEditorGrantKey(request))
  })
}
