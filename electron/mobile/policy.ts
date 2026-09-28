import { createHash } from 'node:crypto'
import { truncateMobileText } from '../../src/lib/mobile'

export interface RemoteToolDecision {
  action: 'review' | 'block'
  reason: string
}

const READ_ONLY_TOOLS = new Set(['read', 'grep', 'find', 'ls'])
const SAFE_VERIFICATION_COMMANDS = new Set([
  'npm test',
  'npm run test',
  'npm run typecheck',
  'npm run lint',
  'npm run build',
  'npm run check',
  'npm run dev',
  'npm run preview',
  'pnpm test',
  'pnpm run test',
  'pnpm run typecheck',
  'pnpm run lint',
  'pnpm run build',
  'pnpm run check',
  'pnpm run dev',
  'pnpm run preview',
  'bun test',
  'bun run test',
  'just inkwell test',
  'npx vitest run',
  'npx tsc --noEmit',
  'npx biome check .',
])

const SAFE_GIT_READ_COMMANDS = new Set([
  'git status --short',
  'git status --porcelain',
  'git status --short --branch',
  'git branch --show-current',
  'git diff --stat',
  'git diff --cached --stat',
  'git diff --name-only',
  'git diff --cached --name-only',
  'git log --oneline -n 10',
])

export type SafeMobileCommandKind = 'verification' | 'git-read' | 'mixed'

/**
 * Conservative pre-execution policy for mobile-origin turns.
 *
 * Verification commands are allowlisted exactly; mutation-capable tools still
 * require the main approval queue and remain blocked by default.
 */
export function classifyRemoteTool(
  toolName: string,
  _input: unknown,
  workspaceTrusted: boolean,
  mode: 'ask' | 'plan' | 'goal' | 'side'
): RemoteToolDecision {
  if (!workspaceTrusted)
    return { action: 'block', reason: 'Needs desktop approval: workspace is not trusted.' }
  if ((mode === 'plan' || mode === 'side') && !READ_ONLY_TOOLS.has(toolName))
    return { action: 'block', reason: 'This mobile mode is read-only; exit the mode to mutate.' }
  return {
    action: 'review',
    reason: 'Needs desktop approval: operation is outside the current durable grant.',
  }
}

export function isSafeVerificationCommand(input: unknown): boolean {
  if (!isRecord(input) || typeof input.command !== 'string') return false
  const command = input.command.trim()
  if (/[\r\n;&|<>`$(){}\\]/u.test(command)) return false
  return SAFE_VERIFICATION_COMMANDS.has(command)
}

export function isSafeGitReadCommand(input: unknown): boolean {
  if (!isRecord(input) || typeof input.command !== 'string') return false
  const command = input.command.trim()
  if (/[\r\n;&|<>`$(){}\\]/u.test(command)) return false
  return SAFE_GIT_READ_COMMANDS.has(command)
}

/**
 * Accepts the narrow compound form coding agents commonly emit for a labelled
 * inspection run. Every executable segment is still checked independently.
 */
export function classifySafeCompoundCommand(
  input: unknown,
  workspacePath: string
): SafeMobileCommandKind | null {
  if (!isRecord(input) || typeof input.command !== 'string') return null
  const command = input.command.trim()
  if (!command.includes('&&') || /[\r\n;|<>`$(){}]/u.test(command)) return null

  let hasVerification = false
  let hasGitRead = false
  for (const segment of command.split(/\s*&&\s*/u)) {
    if (!segment) return null
    if (isExactWorkspaceChange(segment, workspacePath) || isSafeLabel(segment)) continue
    if (SAFE_VERIFICATION_COMMANDS.has(segment)) {
      hasVerification = true
      continue
    }
    if (SAFE_GIT_READ_COMMANDS.has(segment)) {
      hasGitRead = true
      continue
    }
    return null
  }

  if (hasVerification && hasGitRead) return 'mixed'
  if (hasVerification) return 'verification'
  if (hasGitRead) return 'git-read'
  return null
}

function isSafeLabel(segment: string): boolean {
  return /^printf\s+'%s\\n'\s+'--- [A-Za-z0-9 _./:-]{1,64} ---'$/u.test(segment)
}

function isExactWorkspaceChange(segment: string, workspacePath: string): boolean {
  const match = /^cd\s+(?:'([^']+)'|"([^"]+)"|([^\s]+))$/u.exec(segment)
  const requested = match?.[1] ?? match?.[2] ?? match?.[3]
  if (!requested) return false

  const expected = workspacePath.replaceAll('\\', '/').replace(/\/$/u, '')
  const candidates = new Set([expected])
  const drive = /^([A-Za-z]):(\/.*)$/u.exec(expected)
  if (drive) candidates.add(`/${drive[1]?.toLowerCase()}${drive[2]}`)
  const normalized = requested.replaceAll('\\', '/').replace(/\/$/u, '')
  return drive
    ? Array.from(candidates).some(
        (candidate) => candidate.toLowerCase() === normalized.toLowerCase()
      )
    : candidates.has(normalized)
}

export function validateMobileCommandText(text: string): string | null {
  const trimmed = text.trim()
  if (trimmed.startsWith('/')) return 'Mobile slash commands are not supported.'
  if (trimmed.startsWith('!')) return 'Mobile shell syntax is not supported.'
  return null
}

/** Bounds and removes host-local path syntax before a side summary is handed off. */
export function sanitizeMobileSummary(value: string): string {
  const sanitized = value
    .replace(/[A-Za-z]:\\[^\s"'`]+/g, '[path]')
    .replace(/(?:^|\s)(?:\\\\|\/)(?:[^\s"'`]+\/){1,}[^\s"'`]+/g, ' [path]')
  return truncateMobileText(stripUnsafeControls(sanitized), 8 * 1024).text
}

function stripUnsafeControls(value: string): string {
  return Array.from(value)
    .filter((char) => {
      const code = char.codePointAt(0) ?? 0
      return code === 9 || code === 10 || code === 13 || code >= 32
    })
    .join('')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stableValue(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return `[${value.map(stableValue).join(',')}]`
  if (!isRecord(value)) return 'null'
  const record = value
  return `{${Object.keys(record)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableValue(record[key])}`)
    .join(',')}}`
}

/** Hashes a normalized tool operation without exposing its arguments. */
export function remoteOperationHash(toolName: string, input: unknown): string {
  return createHash('sha256').update(stableValue({ toolName, input }), 'utf8').digest('hex')
}
