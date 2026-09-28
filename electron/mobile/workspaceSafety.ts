import { isUtf8 } from 'node:buffer'
import path from 'node:path'
import { checkProtectedPath } from '../services/protectedPaths'

const SENSITIVE_NAMES = new Set([
  '.env',
  '.envrc',
  '.netrc',
  '.npmrc',
  '.pypirc',
  'credentials',
  'credentials.json',
  'credential',
  'credential.json',
  'id_ed25519',
  'id_rsa',
  'service-account.json',
])
const SENSITIVE_SEGMENTS = new Set([
  '.aws',
  '.azure',
  '.git',
  '.gnupg',
  '.kube',
  '.ssh',
  'credential',
  'credentials',
  'keyring',
  'secret',
  'secrets',
])
const SENSITIVE_SUFFIXES = ['.der', '.jks', '.kdb', '.key', '.keystore', '.p12', '.pem', '.pfx']
const SENSITIVE_WORD =
  /(?:^|[._-])(?:access[_-]?key|api[_-]?key|credential|credentials|passwd|password|private[_-]?key|secret|secrets|token|tokens)(?:[._-]|$)/iu
const SECRET_VALUE =
  /(?:^|[,{\s])['"]?[A-Za-z0-9_.-]*(?:access[_-]?(?:key|token)|api[_-]?key|authorization|client[_-]?secret|connection[_-]?string|credential|database[_-]?url|jwt|password|passwd|private[_-]?key|refresh[_-]?token|secret|session[_-]?token|token)[A-Za-z0-9_.-]*['"]?\s*[:=]\s*(?:['"][^'"\r\n]{1,}['"]|[^\s,}\]]+)/imu
const AUTHORIZATION_VALUE =
  /\b(?:authorization|proxy-authorization)\s*:\s*(?:bearer|basic|token)\s+[A-Za-z0-9._~+/=-]{8,}/iu
const TOKEN_PREFIX =
  /\b(?:AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{16,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/u
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/u
const REDACTION = /(?:\[?redacted\]?|<redacted>|secret\s+(?:removed|redacted)|private\s+key)/iu

function hasControlCharacter(value: string): boolean {
  return [...value].some((character) => (character.codePointAt(0) ?? 0) < 32)
}

function pathParts(root: string, target: string): string[] {
  const relative = path.relative(root, target).replaceAll('\\', '/')
  return relative ? relative.split('/') : [path.basename(target)]
}

function sensitiveName(name: string): boolean {
  const normalized = name.toLowerCase()
  return (
    SENSITIVE_NAMES.has(normalized) ||
    normalized.startsWith('.env.') ||
    SENSITIVE_SUFFIXES.some((suffix) => normalized.endsWith(suffix)) ||
    SENSITIVE_WORD.test(normalized)
  )
}

/** Canonical containment check; callers must use real paths. */
export function isWithinWorkspace(root: string, target: string): boolean {
  const relative = path.relative(root, target)
  return (
    relative === '' ||
    (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
  )
}

/** Returns a normalized project-relative display path, never an absolute path. */
export function mobileDisplayPath(root: string, target: string): string | null {
  const relative = path.relative(root, target).replaceAll('\\', '/')
  if (
    !relative ||
    relative.startsWith('../') ||
    relative === '..' ||
    relative
      .split('/')
      .some((part) => !part || part === '.' || part === '..' || hasControlCharacter(part))
  )
    return null
  return relative
}

/** Never expose known credential locations, even when they exist inside a project. */
export function isMobileWorkspacePathForbidden(root: string, target: string): boolean {
  if (checkProtectedPath(target, root)) return true
  return pathParts(root, target).some((part) => {
    const normalized = part.toLowerCase()
    return SENSITIVE_SEGMENTS.has(normalized) || sensitiveName(normalized)
  })
}

/** Detects credential-bearing text before content or snippets cross the mobile boundary. */
export function containsMobileSecret(data: Buffer): boolean {
  if (!isUtf8(data) || data.includes(0)) return false
  const text = data.toString('utf8')
  return (
    SECRET_VALUE.test(text) ||
    AUTHORIZATION_VALUE.test(text) ||
    TOKEN_PREFIX.test(text) ||
    JWT.test(text) ||
    REDACTION.test(text) ||
    text.includes('-----BEGIN')
  )
}
