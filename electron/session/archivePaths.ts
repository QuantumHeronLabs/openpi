import fs from 'node:fs'
import path from 'node:path'
import { isPathInside } from '../services/shellEnv'

export function comparablePath(value: string): string {
  const resolved = path.resolve(value)
  return process.platform === 'win32' ? resolved.toLocaleLowerCase() : resolved
}

export function pathsMatch(left: string, right: string): boolean {
  return comparablePath(left) === comparablePath(right)
}

export function pathIsInside(parentPath: string, childPath: string): boolean {
  return isPathInside(comparablePath(parentPath), comparablePath(childPath))
}

export function containsTraversal(value: string): boolean {
  return value.split(/[\\/]+/).includes('..')
}

export function readSessionWorkspace(filePath: string): string | null {
  try {
    const firstLine = fs.readFileSync(filePath, 'utf8').split(/\r?\n/, 1)[0]
    if (!firstLine) return null
    const parsed: unknown = JSON.parse(firstLine)
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'cwd' in parsed &&
      typeof parsed.cwd === 'string'
    ) {
      return parsed.cwd
    }
  } catch {
    // Invalid or unavailable session headers have no workspace fallback.
  }
  return null
}

export function projectDisplayName(projectPath: string | null): string | null {
  if (!projectPath) return null
  return path.basename(projectPath.replace(/[\\/]+$/, '')) || projectPath
}
