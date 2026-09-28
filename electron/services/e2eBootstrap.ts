import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { app, type BrowserWindow } from 'electron'
import { resolveAgentDir } from './agentDir'

interface E2eBootstrapOptions {
  mainWindow: BrowserWindow | null
  startSession: (cwd: string, sessionFile: string) => Promise<void>
  refreshSessionIndex: () => Promise<void>
}

function writeSession(filePath: string, workspace: string, id: string, request: string): void {
  fs.writeFileSync(
    filePath,
    `${JSON.stringify({
      type: 'session',
      version: 3,
      id,
      cwd: workspace,
      timestamp: new Date().toISOString(),
    })}\n${JSON.stringify({
      type: 'message',
      id: id.slice(0, 8),
      parentId: null,
      timestamp: new Date().toISOString(),
      message: { role: 'user', content: request },
    })}\n`
  )
}

export function bootstrapE2eWorkspace(options: E2eBootstrapOptions): void {
  if (process.env.OPENPI_E2E !== '1') return

  const workspace = path.join(app.getPath('temp'), 'openpi-e2e-workspace')
  fs.mkdirSync(workspace, { recursive: true })
  const fixture = path.join(workspace, 'fixture.ts')
  if (!fs.existsSync(path.join(workspace, '.git'))) {
    execFileSync('git', ['init', '--initial-branch=master'], { cwd: workspace })
    execFileSync('git', ['config', 'user.email', 'openpi-e2e@example.invalid'], { cwd: workspace })
    execFileSync('git', ['config', 'user.name', 'OpenPi E2E'], { cwd: workspace })
    fs.writeFileSync(fixture, 'export const signal = "idle"\n')
    execFileSync('git', ['add', 'fixture.ts'], { cwd: workspace })
    execFileSync('git', ['commit', '-m', 'Initialize visual fixture'], { cwd: workspace })
  }
  execFileSync('git', ['branch', '--move', '--force', 'master'], { cwd: workspace })
  // This is the named temporary E2E repository, never a user workspace.
  execFileSync('git', ['reset', '--hard', 'HEAD'], { cwd: workspace })
  execFileSync('git', ['clean', '-f', '-d'], { cwd: workspace })
  fs.writeFileSync(fixture, 'export const signal = "ready-to-review"\n')
  const safePath = `--${workspace.replace(/^[/\\]/, '').replace(/[/\\:]/g, '-')}--`
  const sessionsDir = path.join(resolveAgentDir(), 'sessions', safePath)
  fs.mkdirSync(sessionsDir, { recursive: true })

  const archiveTarget = path.join(sessionsDir, 'e2e-archive.jsonl')
  const activeSession = path.join(sessionsDir, 'e2e-active.jsonl')
  writeSession(
    archiveTarget,
    workspace,
    '11111111-1111-4111-8111-111111111111',
    'Test archive confirmation dialog'
  )
  writeSession(
    activeSession,
    workspace,
    '22222222-2222-4222-8222-222222222222',
    'Keep this E2E session active'
  )

  const start = () => {
    void options.startSession(workspace, activeSession).then(() => options.refreshSessionIndex())
  }
  if (options.mainWindow?.webContents.isLoading()) {
    options.mainWindow.webContents.once('did-finish-load', start)
  } else {
    start()
  }
}
