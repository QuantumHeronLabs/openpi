import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'

const require = createRequire(import.meta.url)
const launchEnv = { ...process.env }
delete launchEnv.ELECTRON_RUN_AS_NODE

test('archive confirmation is visible above its backdrop', async () => {
  test.setTimeout(90_000)
  const runId = `${process.pid}-${Date.now()}`
  const profileDir = path.resolve(`output/playwright/electron-profile-${runId}`)
  const cacheDir = path.resolve(`output/playwright/electron-cache-${runId}`)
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
      HOME: profileDir,
      USERPROFILE: profileDir,
    },
  })
  try {
    const page = await app.firstWindow({ timeout: 45_000 })
    await page.waitForLoadState('domcontentloaded', { timeout: 45_000 })
    await page.locator('.app-shell').waitFor({ timeout: 45_000 })
    await page.locator('.navigator-project-main').click()
    await expect(page.locator('.navigator-project-title strong')).toHaveText('openpi-e2e-workspace')
    await expect(page.locator('.navigator-project-title strong')).not.toContainText('run-')
    const archiveButton = page.getByRole('button', {
      name: /Archive Test archive confirmation dialog/i,
    })
    await expect(archiveButton).toBeVisible({ timeout: 30_000 })
    await page.screenshot({ path: 'output/playwright/archive-before.png' })
    await archiveButton.click()
    const dialog = page.locator('.arc-dialog')
    await expect(dialog).toBeVisible()
    await expect(page.getByRole('button', { name: 'Close' })).toBeFocused()
    await page.screenshot({ path: 'output/playwright/archive-dialog.png' })
    const geometry = await page.evaluate(() => {
      const dialog = document.querySelector('.arc-dialog')
      const overlay = document.querySelector('.arc-backdrop')
      if (!dialog || !overlay) throw new Error('Archive dialog is missing')
      const bounds = dialog.getBoundingClientRect()
      return {
        dialogZ: getComputedStyle(dialog).zIndex,
        overlayZ: getComputedStyle(overlay).zIndex,
        insideViewport:
          bounds.top >= 0 &&
          bounds.left >= 0 &&
          bounds.bottom <= window.innerHeight &&
          bounds.right <= window.innerWidth,
      }
    })
    expect(Number(geometry.dialogZ)).toBeGreaterThan(Number(geometry.overlayZ))
    expect(geometry.insideViewport).toBe(true)
    for (let index = 0; index < 6; index++) await page.keyboard.press('Tab')
    expect(await page.evaluate(() => document.activeElement?.closest('.arc-dialog') !== null)).toBe(
      true
    )
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(archiveButton).toBeFocused()
    await archiveButton.click()
    await page.getByRole('button', { name: 'Cancel' }).click()
    await expect(dialog).toBeHidden()
    await expect(archiveButton).toBeFocused()
    await archiveButton.click()
    await page.getByRole('button', { name: 'Mark All as Done' }).click()
    await expect(dialog).toBeHidden({ timeout: 15_000 })
    await page.getByRole('button', { name: 'Show archived chats' }).click()
    await expect(page.getByText('Restore archived chat')).toBeVisible()
    await page.screenshot({ path: 'output/playwright/archive-complete.png' })
  } finally {
    await app.evaluate(({ app: electronApp }) => electronApp.exit(0)).catch(() => undefined)
  }
})
