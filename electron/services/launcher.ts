import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type {
  CustomLauncher,
  Launcher,
  LauncherCategory,
  LauncherIcon,
  LauncherLaunchResult,
} from '../../src/lib/launcher'

interface Preset {
  id: string
  label: string
  category: LauncherCategory
  icon: LauncherIcon
  commands: string[]
  appPaths: string[]
  knownPaths: () => string[]
  buildArguments: (workspace: string) => string[]
}

interface ResolvedLauncher extends Launcher {
  executable: string
  arguments: (workspace: string) => string[]
}

const executablePath = (value: string) => value.replace(/^"|"$/g, '').trim()
const programFiles = () =>
  [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean) as string[]

const PRESETS: Preset[] = [
  preset(
    'vs-code',
    'VS Code',
    'editors',
    'code',
    ['code', 'code.cmd', 'Code.exe'],
    ['code.exe'],
    (workspace) => [workspace]
  ),
  preset(
    'cursor',
    'Cursor',
    'editors',
    'code',
    ['cursor', 'Cursor.exe'],
    ['cursor.exe'],
    (workspace) => [workspace]
  ),
  preset(
    'windsurf',
    'Windsurf',
    'editors',
    'code',
    ['windsurf', 'Windsurf.exe'],
    ['windsurf.exe'],
    (workspace) => [workspace]
  ),
  preset(
    'visual-studio',
    'Visual Studio',
    'editors',
    'visual-studio',
    ['devenv', 'devenv.exe'],
    ['devenv.exe'],
    (workspace) => [workspace]
  ),
  preset(
    'intellij',
    'IntelliJ IDEA',
    'editors',
    'jetbrains',
    ['idea64.exe'],
    ['idea64.exe'],
    (workspace) => [workspace]
  ),
  preset(
    'pycharm',
    'PyCharm',
    'editors',
    'jetbrains',
    ['pycharm64.exe'],
    ['pycharm64.exe'],
    (workspace) => [workspace]
  ),
  preset(
    'android-studio',
    'Android Studio',
    'editors',
    'android',
    ['studio64.exe'],
    ['studio64.exe'],
    (workspace) => [workspace]
  ),
  preset('explorer', 'File Explorer', 'system', 'folder', ['explorer.exe'], [], (workspace) => [
    workspace,
  ]),
  preset(
    'windows-terminal',
    'Windows Terminal',
    'terminals',
    'terminal',
    ['wt.exe', 'wt'],
    ['wt.exe'],
    (workspace) => ['-d', workspace]
  ),
  preset(
    'powershell',
    'PowerShell',
    'terminals',
    'terminal',
    ['pwsh.exe', 'pwsh', 'powershell.exe'],
    [],
    (workspace) => ['-NoExit', '-WorkingDirectory', workspace]
  ),
  preset('git-bash', 'Git Bash', 'terminals', 'git', ['git-bash.exe'], [], (workspace) => [
    `--cd=${workspace}`,
  ]),
  preset('wsl', 'WSL', 'terminals', 'wsl', ['wsl.exe', 'wsl'], [], (workspace) => [
    '--cd',
    toWslPath(workspace),
  ]),
]

function preset(
  id: string,
  label: string,
  category: LauncherCategory,
  icon: LauncherIcon,
  commands: string[],
  appPaths: string[],
  argumentBuilder: (workspace: string) => string[]
): Preset {
  return {
    id,
    label,
    category,
    icon,
    commands,
    appPaths,
    buildArguments: argumentBuilder,
    knownPaths: () => knownPathsFor(id),
  }
}

function knownPathsFor(id: string): string[] {
  const local = process.env.LOCALAPPDATA ?? ''
  const paths: Record<string, string[]> = {
    'vs-code': [path.join(local, 'Programs', 'Microsoft VS Code', 'Code.exe')],
    cursor: [path.join(local, 'Programs', 'cursor', 'Cursor.exe')],
    windsurf: [path.join(local, 'Programs', 'Windsurf', 'Windsurf.exe')],
    'git-bash': programFiles().map((root) => path.join(root, 'Git', 'git-bash.exe')),
    intellij: programFiles().flatMap((root) => [
      path.join(root, 'JetBrains', 'IntelliJ IDEA', 'bin', 'idea64.exe'),
    ]),
    pycharm: programFiles().flatMap((root) => [
      path.join(root, 'JetBrains', 'PyCharm', 'bin', 'pycharm64.exe'),
    ]),
    'android-studio': programFiles().map((root) =>
      path.join(root, 'Android', 'Android Studio', 'bin', 'studio64.exe')
    ),
  }
  return paths[id] ?? []
}

function commandPath(command: string): string | null {
  const result = spawnSync('where.exe', [command], { encoding: 'utf8', windowsHide: true })
  const first = result.status === 0 ? result.stdout.split(/\r?\n/).find(Boolean) : undefined
  const executable = first ? executablePath(first) : null
  return executable && /\.(?:exe|com)$/i.test(executable) ? executable : null
}

function appPathPath(name: string): string | null {
  for (const hive of ['HKCU', 'HKLM']) {
    const key = `${hive}\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\App Paths\\${name}`
    const result = spawnSync('reg.exe', ['query', key, '/ve'], {
      encoding: 'utf8',
      windowsHide: true,
    })
    const match = result.status === 0 ? result.stdout.match(/REG_SZ\s+(.+)\s*$/m) : null
    if (match?.[1] && fs.existsSync(executablePath(match[1]))) return executablePath(match[1])
  }
  return null
}

function resolvePreset(preset: Preset): string | null {
  // App Paths resolves the actual executable instead of a PATH .cmd shim.
  for (const appPath of preset.appPaths) {
    const found = appPathPath(appPath)
    if (found) return found
  }
  for (const command of preset.commands) {
    const found = commandPath(command)
    if (found) return found
  }
  return preset.knownPaths().find((candidate) => fs.existsSync(candidate)) ?? null
}

function toWslPath(workspace: string): string {
  const match = workspace.match(/^([A-Za-z]):\\(.*)$/)
  return match ? `/mnt/${match[1].toLowerCase()}/${match[2].replace(/\\/g, '/')}` : workspace
}

export function expandLauncherArguments(launcher: CustomLauncher, workspace: string): string[] {
  return launcher.arguments.map((argument) => argument.replaceAll('{workspace}', workspace))
}

export function listLaunchers(custom: CustomLauncher[]): Launcher[] {
  if (process.platform !== 'win32') return custom.map((item) => customMetadata(item))
  const presets = PRESETS.map((preset) => {
    const executable = resolvePreset(preset)
    return {
      id: preset.id,
      label: preset.label,
      category: preset.category,
      icon: preset.icon,
      available: Boolean(executable),
      source: 'preset' as const,
      detail: executable ? path.dirname(executable) : null,
    }
  })
  return [
    ...presets.filter((item) => item.available),
    ...custom.map(customMetadata).filter((item) => item.available),
  ]
}

function customMetadata(item: CustomLauncher): Launcher {
  return {
    id: item.id,
    label: item.label,
    category: 'editors',
    icon: 'custom',
    available: fs.existsSync(item.executable),
    source: 'custom',
    detail: item.executable,
  }
}

function resolveLauncher(id: string, custom: CustomLauncher[]): ResolvedLauncher | null {
  const preset = PRESETS.find((item) => item.id === id)
  if (preset) {
    const executable = resolvePreset(preset)
    if (!executable) return null
    return {
      ...preset,
      executable,
      arguments: preset.buildArguments,
      available: true,
      source: 'preset',
      detail: path.dirname(executable),
    }
  }
  const user = custom.find((item) => item.id === id)
  return user && fs.existsSync(user.executable)
    ? {
        ...customMetadata(user),
        executable: user.executable,
        arguments: (workspace) => expandLauncherArguments(user, workspace),
      }
    : null
}

export function launchLauncher(
  id: string,
  workspace: string,
  custom: CustomLauncher[]
): LauncherLaunchResult {
  if (process.platform !== 'win32')
    throw new Error('System launchers are currently available on Windows only.')
  const launcher = resolveLauncher(id, custom)
  if (!launcher)
    throw new Error('That launcher is no longer available. Refresh detection and try again.')
  if (!path.isAbsolute(workspace) || workspace.startsWith('ssh://'))
    throw new Error('Local applications cannot open a remote workspace.')
  const args = launcher.arguments(workspace)
  const child = spawn(launcher.executable, args, {
    cwd: workspace,
    detached: true,
    stdio: 'ignore',
    windowsHide: false,
  })
  child.unref()
  return { id, command: launcher.executable, arguments: args }
}
