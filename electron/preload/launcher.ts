import { ipcRenderer } from 'electron'
import { IPC } from '../../src/lib/ipc'
import {
  type CustomLauncher,
  type Launcher,
  type LauncherLaunchResult,
  launcherCustomRemoveSchema,
  launcherCustomSaveSchema,
  launcherLaunchRequestSchema,
} from '../../src/lib/launcher'

export const launcherApi = {
  listLaunchers: (): Promise<Launcher[]> => ipcRenderer.invoke(IPC.LAUNCHER_LIST),
  refreshLaunchers: (): Promise<Launcher[]> => ipcRenderer.invoke(IPC.LAUNCHER_REFRESH),
  launchLauncher: (id: string): Promise<LauncherLaunchResult> =>
    ipcRenderer.invoke(IPC.LAUNCHER_LAUNCH, launcherLaunchRequestSchema.parse({ id })),
  pickLauncherExecutable: (): Promise<string | null> =>
    ipcRenderer.invoke(IPC.LAUNCHER_PICK_EXECUTABLE),
  listCustomLaunchers: (): Promise<CustomLauncher[]> =>
    ipcRenderer.invoke(IPC.LAUNCHER_CUSTOM_LIST),
  saveCustomLauncher: (
    launcher: Omit<CustomLauncher, 'id'> & { id?: string }
  ): Promise<CustomLauncher[]> =>
    ipcRenderer.invoke(IPC.LAUNCHER_CUSTOM_SAVE, launcherCustomSaveSchema.parse(launcher)),
  removeCustomLauncher: (id: string): Promise<CustomLauncher[]> =>
    ipcRenderer.invoke(IPC.LAUNCHER_CUSTOM_REMOVE, launcherCustomRemoveSchema.parse({ id })),
} as const
