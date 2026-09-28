import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { type CodexReadiness, codexReadinessSchema } from '../../src/lib/improvement'

const execFileAsync = promisify(execFile)

export async function checkCodexReadiness(): Promise<CodexReadiness> {
  try {
    const { stdout, stderr } = await execFileAsync('codex.cmd', ['exec', '--help'], {
      windowsHide: true,
      timeout: 12_000,
      maxBuffer: 64_000,
    })
    const output = `${stdout}\n${stderr}`
    if (!/--json/.test(output) || !/--ephemeral/.test(output) || !/--sandbox/.test(output)) {
      return codexReadinessSchema.parse({
        available: false,
        version: null,
        reason: 'Codex CLI is installed but does not support the required isolated exec features.',
      })
    }
    const version = await execFileAsync('codex.cmd', ['--version'], {
      windowsHide: true,
      timeout: 12_000,
      maxBuffer: 4_000,
    })
    return codexReadinessSchema.parse({
      available: true,
      version: version.stdout.trim() || null,
      reason: null,
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return codexReadinessSchema.parse({
      available: false,
      version: null,
      reason: `Codex CLI is not ready: ${message.slice(0, 500)}`,
    })
  }
}
