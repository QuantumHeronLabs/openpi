import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'

const require = createRequire(import.meta.url)
const launchEnv = { ...process.env }
delete launchEnv.ELECTRON_RUN_AS_NODE

const viewports = [
  { name: 'standard', width: 1280, height: 820 },
  { name: 'compact', width: 900, height: 600 },
  { name: 'wide', width: 1600, height: 960 },
] as const

test('signal-lattice surfaces remain stable across themes and breakpoints', async () => {
  test.setTimeout(180_000)
  const runId = `${process.pid}-${Date.now()}`
  const profileDir = path.resolve(`output/playwright/signal-profile-${runId}`)
  const cacheDir = path.resolve(`output/playwright/signal-cache-${runId}`)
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
    await page.setViewportSize({ width: 1280, height: 820 })
    await page.locator('.navigator-project-main').click()
    for (const theme of ['dark', 'light'] as const) {
      await page.evaluate((value) => {
        document.documentElement.dataset.theme = value
        document.documentElement.dataset.colorScheme = value
        window.dispatchEvent(new Event('openpi:theme-changed'))
      }, theme)
      for (const viewport of viewports) {
        await page.setViewportSize({ width: viewport.width, height: viewport.height })
        await page.getByRole('button', { name: 'Show homescreen' }).click()
        await expect(page.locator('.overview-hero')).toBeVisible()
        await expect(page).toHaveScreenshot(`overview-${theme}-${viewport.name}.png`, {
          animations: 'disabled',
          mask: [page.locator('.homescreen-session-meta')],
        })
        await page.getByRole('button', { name: 'Show homescreen' }).click()
        await expect(page.locator('.conversation-wrap')).toBeVisible()
        await expect(page).toHaveScreenshot(`conversation-${theme}-${viewport.name}.png`, {
          animations: 'disabled',
        })
      }
      await page.setViewportSize({ width: 1280, height: 820 })
      const contextTab = page.getByRole('button', { name: 'Context', exact: true })
      if (!(await contextTab.isVisible())) await page.keyboard.press('Control+Shift+G')
      await expect(contextTab).toBeVisible()
      await contextTab.click()
      await page.getByRole('button', { name: 'Pulse', exact: true }).click()
      await expect(page.locator('.pulse-panel-header')).toBeVisible()
      await expect(page).toHaveScreenshot(`project-pulse-${theme}.png`, {
        animations: 'disabled',
      })

      await page.locator('.rp-sidebar-tab').filter({ hasText: 'Review' }).click()
      const changedFile = page.getByText('fixture.ts', { exact: true }).first()
      await expect(changedFile).toBeVisible({ timeout: 20_000 })
      await changedFile.click()
      await expect(page.locator('.review-diff-renderer')).not.toContainText('Loading diff…')
      await expect(page.locator('.review-diff-renderer')).toContainText('ready-to-review')
      await expect(page).toHaveScreenshot(`review-${theme}.png`, {
        animations: 'disabled',
      })

      await page.getByRole('button', { name: 'Customize OpenPi' }).click()
      await expect(page.getByRole('dialog', { name: 'Customize OpenPi' })).toBeVisible()
      await expect(page).toHaveScreenshot(`customizations-${theme}.png`, {
        animations: 'disabled',
      })
      await page.keyboard.press('Escape')
    }
  } finally {
    await app.evaluate(({ app: electronApp }) => electronApp.exit(0)).catch(() => undefined)
  }
})
