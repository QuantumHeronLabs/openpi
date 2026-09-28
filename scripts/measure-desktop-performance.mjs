import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'

const repo = path.resolve(process.argv[2] ?? process.cwd())
const requireFromRepo = createRequire(path.join(repo, 'package.json'))
const { _electron: electron } = requireFromRepo('@playwright/test')
const electronPath = requireFromRepo('electron')

function writeLongSession(filePath, workspace, count = 200) {
  const now = new Date().toISOString()
  const lines = [
    JSON.stringify({
      type: 'session',
      version: 3,
      id: '33333333-3333-4333-8333-333333333333',
      cwd: workspace,
      timestamp: now,
    }),
  ]
  let parentId = null
  for (let index = 0; index < count; index += 1) {
    const id = index.toString(16).padStart(8, '0')
    lines.push(
      JSON.stringify({
        type: 'message',
        id,
        parentId,
        timestamp: now,
        message: {
          role: index % 2 === 0 ? 'user' : 'assistant',
          content: `Activity ${index}: ${'bounded output '.repeat(30)}`,
        },
      })
    )
    parentId = id
  }
  fs.writeFileSync(filePath, `${lines.join('\n')}\n`)
}

async function afterPaint(page) {
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  )
}

async function measure(label, action) {
  const startedAt = performance.now()
  await action()
  return [label, Math.round((performance.now() - startedAt) * 10) / 10]
}

const runRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-perf-'))
const profileDir = path.join(runRoot, 'profile')
const cacheDir = path.join(runRoot, 'cache')
const agentDir = path.join(profileDir, 'pi-agent')
const secondWorkspace = path.join(runRoot, 'second-workspace')
const startupTraceFile = path.join(runRoot, 'startup.ndjson')
fs.mkdirSync(profileDir, { recursive: true })
fs.mkdirSync(cacheDir, { recursive: true })
fs.mkdirSync(secondWorkspace, { recursive: true })

const launchStartedAt = performance.now()
const app = await electron.launch({
  args: ['.', `--user-data-dir=${profileDir}`, `--disk-cache-dir=${cacheDir}`],
  cwd: repo,
  executablePath: electronPath,
  env: {
    ...process.env,
    ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
    ELECTRON_USER_DATA_DIR: profileDir,
    ELECTRON_CACHE_DIR: cacheDir,
    OPENPI_E2E: '1',
    OPENPI_PERF_TRACE: '1',
    OPENPI_PERF_TRACE_FILE: startupTraceFile,
    OPENPI_AGENT_DIR: agentDir,
  },
})
const startupPhases = []

try {
  const page = await app.firstWindow({ timeout: 45_000 })
  await page.locator('.app-shell').waitFor({ timeout: 45_000 })
  await afterPaint(page)
  const startupToShellMs = Math.round((performance.now() - launchStartedAt) * 10) / 10

  const resumeStartedAt = performance.now()
  await page.locator('.topbar-active-thread-button').waitFor({ timeout: 45_000 })
  await page.locator('.message-list').waitFor({ timeout: 45_000 })
  await afterPaint(page)
  const resumeToConversationMs = Math.round((performance.now() - resumeStartedAt) * 10) / 10

  const sessionFiles = []
  const visit = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const item = path.join(directory, entry.name)
      if (entry.isDirectory()) visit(item)
      else if (entry.name.endsWith('.jsonl')) sessionFiles.push(item)
    }
  }
  visit(path.join(agentDir, 'sessions'))
  const active = sessionFiles.find((item) => item.endsWith('e2e-active.jsonl'))
  const long = sessionFiles.find((item) => item.endsWith('e2e-archive.jsonl'))
  if (!active || !long) throw new Error('E2E sessions were not created')
  const workspace = JSON.parse(fs.readFileSync(active, 'utf8').split('\n')[0]).cwd
  writeLongSession(long, workspace)

  const [longLabel, longRenderMs] = await measure('longActivityRenderMs', async () => {
    await page.evaluate((sessionPath) => window.openpi.openSession({ path: sessionPath }), long)
    await page.locator('.message-list').waitFor({ timeout: 45_000 })
    await page.waitForFunction(() => document.querySelectorAll('.message-list-item').length > 0)
    await afterPaint(page)
  })

  const [threadLabel, threadSwitchMs] = await measure('threadSwitchMs', async () => {
    await page.evaluate((sessionPath) => window.openpi.openSession({ path: sessionPath }), active)
    await page.locator('.message-list').waitFor({ timeout: 45_000 })
    await afterPaint(page)
  })

  const [workspaceLabel, workspaceSwitchMs] = await measure('workspaceSwitchMs', async () => {
    await page.evaluate((cwd) => window.openpi.newSession(cwd, 'local'), secondWorkspace)
    await page.locator('.empty-session-title').waitFor({ timeout: 45_000 })
    await afterPaint(page)
  })

  const renderedLongItems = await page.evaluate(async (sessionPath) => {
    await window.openpi.openSession({ path: sessionPath })
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    return document.querySelectorAll('.message-list-item').length
  }, long)
  const bridgeSamples = await page.evaluate(async () => {
    const samples = []
    for (let index = 0; index < 10; index += 1) {
      const startedAt = performance.now()
      await window.openpi.mobileAccess.getStatus()
      samples.push(performance.now() - startedAt)
    }
    return samples.sort((left, right) => left - right)
  })
  if (fs.existsSync(startupTraceFile)) {
    startupPhases.push(
      ...fs
        .readFileSync(startupTraceFile, 'utf8')
        .trim()
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => JSON.parse(line))
    )
  }

  console.log(
    JSON.stringify({
      startupToShellMs,
      resumeToConversationMs,
      [longLabel]: longRenderMs,
      [threadLabel]: threadSwitchMs,
      [workspaceLabel]: workspaceSwitchMs,
      longActivityMessages: 200,
      renderedLongItems,
      bridgeStatusP50Ms: Math.round(bridgeSamples[4] * 10) / 10,
      bridgeStatusP95Ms: Math.round(bridgeSamples[9] * 10) / 10,
      startupPhases,
    })
  )
} finally {
  await app.evaluate(({ app: electronApp }) => electronApp.exit(0)).catch(() => undefined)
  await new Promise((resolve) => setTimeout(resolve, 750))
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      fs.rmSync(runRoot, { recursive: true, force: true })
      break
    } catch (error) {
      if (attempt === 3 || error?.code !== 'EBUSY') {
        console.warn(`Unable to remove isolated benchmark directory: ${String(error)}`)
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
  }
}
