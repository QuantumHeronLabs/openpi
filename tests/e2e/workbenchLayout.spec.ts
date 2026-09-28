import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { _electron as electron, expect, test } from '@playwright/test'

const require = createRequire(import.meta.url)
const launchEnv = { ...process.env }
delete launchEnv.ELECTRON_RUN_AS_NODE

test('workbench drawers honor the breakpoint contract and restore after widening', async () => {
  test.setTimeout(120_000)
  const runId = `${process.pid}-${Date.now()}`
  const profileDir = path.resolve(`output/playwright/layout-profile-${runId}`)
  const cacheDir = path.resolve(`output/playwright/layout-cache-${runId}`)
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
    const projectMain = page.locator('.navigator-project-main').first()
    const projectDisclosure = page.locator('.navigator-project-disclosure').first()
    const composer = page.locator('.composer-box textarea')
    await composer.fill('rail draft')

    await page.setViewportSize({ width: 1280, height: 600 })
    await projectMain.click()

    await expect(page.locator('.thread-sidebar')).toBeVisible()
    await expect(page.locator('.rp-container')).toBeVisible()
    await expect(composer).toHaveValue('rail draft')
    await expect(projectMain).toHaveAttribute('aria-current', 'location')
    await expect(projectDisclosure).toHaveAttribute('aria-controls', /navigator-chats-/)
    await expect(projectDisclosure).toHaveAttribute('aria-expanded', 'true')

    // Disclosure is independent from project selection, including for the active project.
    await projectDisclosure.click()
    await expect(projectDisclosure).toHaveAttribute('aria-expanded', 'false')
    await expect(composer).toHaveValue('rail draft')
    await projectMain.click()
    await expect(projectDisclosure).toHaveAttribute('aria-expanded', 'true')
    await expect(composer).toHaveValue('rail draft')
    expect(
      await page.locator('.thread-sidebar').evaluate((node) => getComputedStyle(node).position)
    ).toBe('static')
    expect(
      await page.locator('.rp-container').evaluate((node) => getComputedStyle(node).position)
    ).toBe('static')

    await page.setViewportSize({ width: 1279, height: 600 })
    expect(
      await page.locator('.rp-container').evaluate((node) => getComputedStyle(node).position)
    ).toBe('absolute')

    await page.setViewportSize({ width: 960, height: 600 })
    expect(
      await page.locator('.thread-sidebar').evaluate((node) => getComputedStyle(node).position)
    ).toBe('static')
    expect(
      await page.locator('.rp-container').evaluate((node) => getComputedStyle(node).position)
    ).toBe('absolute')

    await page.setViewportSize({ width: 900, height: 600 })
    expect(
      await page.locator('.thread-sidebar').evaluate((node) => getComputedStyle(node).position)
    ).toBe('absolute')
    await expect(page.locator('.rp-container')).toBeHidden()

    await page.setViewportSize({ width: 1440, height: 600 })
    await expect(page.locator('.rp-container')).toBeVisible()
    await expect(page.locator('.thread-sidebar')).toBeVisible()

    // At the tablet-desktop boundary, the navigator is a persistent rail—not a
    // drawer—so selecting a project must not dim the composer or mount a click-to-close layer.
    await page.setViewportSize({ width: 1000, height: 600 })
    const sidebarBox = await page.locator('.thread-sidebar').boundingBox()
    const scrimBox = await page.locator('.workbench-drawer-scrim').boundingBox()
    expect(sidebarBox).not.toBeNull()
    expect(scrimBox).not.toBeNull()
    if (sidebarBox && scrimBox)
      expect(scrimBox.x).toBeGreaterThanOrEqual(sidebarBox.x + sidebarBox.width - 1)
    await projectMain.click()
    await expect(page.locator('.thread-sidebar')).toBeVisible()
    await expect(composer).toHaveValue('rail draft')
    await page.locator('.workbench-drawer-scrim').click()
    await expect(page.locator('.thread-sidebar')).toBeVisible()
    await expect(page.locator('.workbench-drawer-scrim')).toHaveCount(0)
    await expect(composer).toHaveValue('rail draft')

    await page.setViewportSize({ width: 900, height: 600 })
    await expect(page.locator('.thread-sidebar')).toBeVisible()
    await expect(page.locator('.workbench-drawer-scrim')).toHaveCount(0)
    await expect(composer).toHaveValue('rail draft')
  } finally {
    await app.evaluate(({ app: electronApp }) => electronApp.exit(0)).catch(() => undefined)
  }
})
