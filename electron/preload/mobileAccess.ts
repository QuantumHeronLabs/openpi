import { ipcRenderer } from 'electron'
import { IPC } from '../../src/lib/ipc'
import type {
  MobileAccessEditorGrant,
  MobileAccessPairing,
  MobileAccessPairingRequest,
  MobileAccessSettings,
  MobileAccessStatus,
} from '../../src/lib/mobileAccess'

export const mobileAccessApi = {
  getStatus: (): Promise<MobileAccessStatus> => ipcRenderer.invoke(IPC.MOBILE_ACCESS_STATUS),
  setSettings: (settings: MobileAccessSettings): Promise<MobileAccessStatus> =>
    ipcRenderer.invoke(IPC.MOBILE_ACCESS_SET, settings),
  createPairing: (
    request: MobileAccessPairingRequest = { version: 1 }
  ): Promise<MobileAccessPairing> => ipcRenderer.invoke(IPC.MOBILE_ACCESS_PAIR, request),
  revoke: (deviceId: string): Promise<MobileAccessStatus> =>
    ipcRenderer.invoke(IPC.MOBILE_ACCESS_REVOKE, { deviceId }),
  issueEditorGrant: (grant: MobileAccessEditorGrant): Promise<MobileAccessStatus> =>
    ipcRenderer.invoke(IPC.MOBILE_ACCESS_EDITOR_GRANT, grant),
  removeEditorGrant: (deviceId: string): Promise<MobileAccessStatus> =>
    ipcRenderer.invoke(IPC.MOBILE_ACCESS_EDITOR_REMOVE, { deviceId }),
  resetEditorGrantKey: (deviceId: string): Promise<MobileAccessStatus> =>
    ipcRenderer.invoke(IPC.MOBILE_ACCESS_EDITOR_RESET, { deviceId }),
} as const
