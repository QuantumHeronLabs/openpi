import { dialog, type IpcMain } from 'electron'
import { IPC } from '../../src/lib/ipc'
import {
  type CustomLauncher,
  customLaunchersSchema,
  type Launcher,
  type LauncherLaunchResult,
  launcherCustomRemoveSchema,
  launcherCustomSaveSchema,
  launcherLaunchRequestSchema,
} from '../../src/lib/launcher'
import { launchLauncher, listLaunchers } from '../services/launcher'

const PREF_KEY = 'launchers.custom'

interface LauncherIpcDeps {
  ipcMain: IpcMain
  getPref: (key: string) => string | null
  setPref: (key: string, value: string) => void
  getCwd: () => string | null
}

function customLaunchers(deps: LauncherIpcDeps): CustomLauncher[] {
  const value = deps.getPref(PREF_KEY)
  if (!value) return []
  try {
    return customLaunchersSchema.parse(JSON.parse(value))
  } catch {
    return []
  }
}

function saveCustomLaunchers(deps: LauncherIpcDeps, launchers: CustomLauncher[]): void {
  deps.setPref(PREF_KEY, JSON.stringify(customLaunchersSchema.parse(launchers)))
}

export function registerLauncherIpc(deps: LauncherIpcDeps): void {
  deps.ipcMain.handle(IPC.LAUNCHER_LIST, (): Launcher[] => listLaunchers(customLaunchers(deps)))
  deps.ipcMain.handle(IPC.LAUNCHER_REFRESH, (): Launcher[] => listLaunchers(customLaunchers(deps)))
  deps.ipcMain.handle(IPC.LAUNCHER_LAUNCH, (_event, raw: unknown): LauncherLaunchResult => {
    const { id } = launcherLaunchRequestSchema.parse(raw)
    const cwd = deps.getCwd()
    if (!cwd) throw new Error('Open a local workspace before launching an application.')
    return launchLauncher(id, cwd, customLaunchers(deps))
  })
  deps.ipcMain.handle(IPC.LAUNCHER_PICK_EXECUTABLE, async (): Promise<string | null> => {
    const picked = await dialog.showOpenDialog({ properties: ['openFile'] })
    return picked.canceled ? null : (picked.filePaths[0] ?? null)
  })
  deps.ipcMain.handle(IPC.LAUNCHER_CUSTOM_SAVE, (_event, raw: unknown): CustomLauncher[] => {
    const input = launcherCustomSaveSchema.parse(raw)
    const existing = customLaunchers(deps)
    const id = input.id ?? `custom-${Date.now().toString(36)}`
    const next = {
      id,
      label: input.label,
      executable: input.executable,
      arguments: input.arguments,
    }
    const saved = existing.some((item) => item.id === id)
      ? existing.map((item) => (item.id === id ? next : item))
      : [...existing, next]
    saveCustomLaunchers(deps, saved)
    return saved
  })
  deps.ipcMain.handle(IPC.LAUNCHER_CUSTOM_REMOVE, (_event, raw: unknown): CustomLauncher[] => {
    const { id } = launcherCustomRemoveSchema.parse(raw)
    const saved = customLaunchers(deps).filter((item) => item.id !== id)
    saveCustomLaunchers(deps, saved)
    return saved
  })
  deps.ipcMain.handle(IPC.LAUNCHER_CUSTOM_LIST, (): CustomLauncher[] => customLaunchers(deps))
}
