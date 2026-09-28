import { describe, expect, it } from 'vitest'
import {
  classifyRemoteTool,
  classifySafeCompoundCommand,
  isSafeVerificationCommand,
  sanitizeMobileSummary,
  validateMobileCommandText,
} from '../electron/mobile/policy'

describe('mobile-origin pre-execution policy', () => {
  it('routes read/search/list tools to main for current-grant revalidation', () => {
    for (const name of ['read', 'grep', 'find', 'ls'])
      expect(classifyRemoteTool(name, {}, true, 'ask').action).toBe('review')
  })

  it('blocks shell, mutation, and unknown tools before execution', () => {
    for (const name of ['bash', 'write', 'edit', 'git', 'custom_tool']) {
      const decision = classifyRemoteTool(name, {}, true, 'ask')
      expect(decision.action).toBe('review')
      expect(decision.reason).toContain('Needs desktop approval')
    }
  })

  it('allows only exact trusted verification commands', () => {
    expect(isSafeVerificationCommand({ command: 'npm run typecheck' })).toBe(true)
    expect(isSafeVerificationCommand({ command: 'npx vitest run' })).toBe(true)
    expect(isSafeVerificationCommand({ command: 'npm run check' })).toBe(true)
    expect(isSafeVerificationCommand({ command: 'npm run dev' })).toBe(true)
    expect(isSafeVerificationCommand({ command: 'npm test && echo done' })).toBe(false)
    expect(isSafeVerificationCommand({ command: 'npm test > output.txt' })).toBe(false)
    expect(isSafeVerificationCommand({ command: 'npm install' })).toBe(false)
    expect(classifyRemoteTool('bash', { command: 'npm test' }, false, 'ask').action).toBe('block')
    expect(classifyRemoteTool('bash', { command: 'npm test' }, true, 'plan').action).toBe('block')
  })

  it('validates each segment of a labelled compound inspection command', () => {
    const workspace = 'C:\\Users\\cwade\\code\\personalpage'
    expect(
      classifySafeCompoundCommand(
        {
          command:
            "cd /c/Users/cwade/code/personalpage && printf '%s\\n' '--- branch ---' && git branch --show-current && printf '%s\\n' '--- npm run check ---' && npm run check",
        },
        workspace
      )
    ).toBe('mixed')
    expect(
      classifySafeCompoundCommand(
        { command: 'cd /c/Users/cwade/code/other && npm run check' },
        workspace
      )
    ).toBeNull()
    expect(
      classifySafeCompoundCommand(
        { command: "npm run check && printf '%s\\n' '--- done ---' && whoami" },
        workspace
      )
    ).toBeNull()
  })

  it('rejects mobile slash commands and direct shell syntax', () => {
    expect(validateMobileCommandText('/status')).toContain('slash')
    expect(validateMobileCommandText('!git status')).toContain('shell')
    expect(validateMobileCommandText('please inspect the failing test')).toBeNull()
  })

  it('makes Plan and Side mutation blocking non-overridable', () => {
    for (const mode of ['plan', 'side'] as const) {
      const decision = classifyRemoteTool('edit', {}, true, mode)
      expect(decision).toEqual({
        action: 'block',
        reason: 'This mobile mode is read-only; exit the mode to mutate.',
      })
      expect(classifyRemoteTool('bash', { command: 'npm test' }, true, mode)).toEqual(decision)
    }
  })

  it('sanitizes a bounded Side handoff without exposing host paths', () => {
    const summary = sanitizeMobileSummary(
      'Found C:\\Users\\cwade\\repo\\README.md and /home/cwade/repo/src/App.tsx'
    )
    expect(summary).not.toContain('C:\\Users')
    expect(summary).not.toContain('/home/cwade')
    expect(summary).toContain('[path]')
    expect(Buffer.byteLength(summary)).toBeLessThanOrEqual(8 * 1024)
  })
})
