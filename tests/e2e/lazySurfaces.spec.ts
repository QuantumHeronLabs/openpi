import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'

const require = createRequire(import.meta.url)
const launchEnv = { ...process.env }
delete launchEnv.ELECTRON_RUN_AS_NODE

async function removeRunRoot(runRoot: string): Promise<void> {
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      fs.rmSync(runRoot, { recursive: true, force: true })
      return
    } catch (error) {
      if (attempt === 3 || !(error instanceof Error) || !error.message.includes('EBUSY')) return
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
  }
}

test('deferred workbench surfaces load when requested', async () => {
  test.setTimeout(120_000)
  const runRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'openpi-lazy-surfaces-'))
  const profileDir = path.join(runRoot, 'profile')
  const cacheDir = path.join(runRoot, 'cache')
  fs.mkdirSync(profileDir, { recursive: true })
  fs.mkdirSync(cacheDir, { recursive: true })
  const app = await electron.launch({
    args: ['.', `--user-data-dir=${profileDir}`, `--disk-cache-dir=${cacheDir}`],
    executablePath: require('electron'),
    env: {
      ...launchEnv,
      ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
      ELECTRON_USER_DATA_DIR: profileDir,
      ELECTRON_CACHE_DIR: cacheDir,
      OPENPI_E2E: '1',
      OPENPI_AGENT_DIR: path.join(profileDir, 'pi-agent'),
    },
  })

  try {
    const page = await app.firstWindow({ timeout: 45_000 })
    await page.locator('.app-shell').waitFor({ timeout: 45_000 })
    await page.setViewportSize({ width: 1280, height: 820 })
    await page.locator('.navigator-project-main').first().click()

    await page.getByRole('button', { name: 'Show homescreen' }).click()
    await expect(page.locator('.homescreen')).toBeVisible()
    await page.getByRole('button', { name: 'Show homescreen' }).click()

    await page.keyboard.press('Control+J')
    await expect(page.locator('.terminal-panel')).toBeVisible()
    await page.locator('.terminal-panel-close').click()
    await expect(page.locator('.terminal-panel')).toBeHidden()
    await page.keyboard.press('Control+J')
    await expect(page.locator('.terminal-panel')).toBeVisible()

    await page.locator('.rp-sidebar-tab').filter({ hasText: 'Review' }).click()
    const changedFile = page.getByText('fixture.ts', { exact: true }).first()
    await expect(changedFile).toBeVisible({ timeout: 20_000 })
    await changedFile.click()
    await expect(page.locator('.review-diff-renderer')).toContainText('ready-to-review')

    await page.getByRole('button', { name: 'Customize OpenPi' }).click()
    await expect(page.getByRole('dialog', { name: 'Customize OpenPi' })).toBeVisible()
    await page.getByRole('button', { name: 'Keybindings' }).click()
    const terminalBinding = page.locator('.kbd-row').filter({ hasText: 'Toggle Terminal' })
    await expect(terminalBinding).toContainText('Ctrl')
    await expect(terminalBinding).not.toContainText('⌘')
  } finally {
    await app.evaluate(({ app: electronApp }) => electronApp.exit(0)).catch(() => undefined)
    await new Promise((resolve) => setTimeout(resolve, 750))
    await removeRunRoot(runRoot)
  }
})
