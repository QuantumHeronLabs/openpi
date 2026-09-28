import fs from 'node:fs'
import path from 'node:path'
import { canonicalizePath } from '../session/sessionEntryUtils'

export interface ArchivedMobileThread {
  sessionPath: string
  sessionId: string
  workspacePath: string
  title: string
  updatedAt: string
}

export function listArchivedMobileThreads(agentDir: string): ArchivedMobileThread[] {
  const sessionsDir = path.join(agentDir, 'sessions')
  let directories: fs.Dirent[]
  try {
    directories = fs.readdirSync(sessionsDir, { withFileTypes: true })
  } catch {
    return []
  }

  const result: ArchivedMobileThread[] = []
  for (const directory of directories) {
    if (!directory.isDirectory()) continue
    const directoryPath = path.join(sessionsDir, directory.name)
    let files: string[]
    try {
      files = fs.readdirSync(directoryPath)
    } catch {
      continue
    }
    for (const file of files) {
      if (!file.endsWith('.jsonl.archived')) continue
      const sessionPath = path.join(directoryPath, file)
      const parsed = readArchivedMobileThread(sessionPath)
      if (parsed) result.push(parsed)
    }
  }
  return result.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
}

function readArchivedMobileThread(sessionPath: string): ArchivedMobileThread | null {
  try {
    const stat = fs.statSync(sessionPath)
    const lines = fs.readFileSync(sessionPath, 'utf8').split(/\r?\n/)
    const header = parseRecord(lines[0])
    if (header?.type !== 'session' || typeof header.id !== 'string') return null
    if (typeof header.cwd !== 'string' || header.cwd.length === 0) return null
    return {
      sessionPath,
      sessionId: header.id,
      workspacePath: canonicalizePath(header.cwd),
      title: archivedTitle(lines) ?? 'Archived chat',
      updatedAt: stat.mtime.toISOString(),
    }
  } catch {
    return null
  }
}

function archivedTitle(lines: string[]): string | null {
  for (const line of lines) {
    const entry = parseRecord(line)
    if (entry?.type === 'session_info' && typeof entry.name === 'string' && entry.name.trim()) {
      return entry.name.trim().slice(0, 256)
    }
    if (entry?.type !== 'message' || !isRecord(entry.message)) continue
    if (entry.message.role !== 'user') continue
    const text = messageText(entry.message.content)
    if (text) return text.slice(0, 256)
  }
  return null
}

function messageText(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() || null
  if (!Array.isArray(value)) return null
  const text = value
    .filter(isRecord)
    .filter((part) => part.type === 'text' && typeof part.text === 'string')
    .map((part) => (typeof part.text === 'string' ? part.text : ''))
    .join(' ')
    .trim()
  return text || null
}

function parseRecord(line: string | undefined): Record<string, unknown> | null {
  if (!line?.trim()) return null
  try {
    const parsed: unknown = JSON.parse(line)
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
