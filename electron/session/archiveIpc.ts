import fs from 'node:fs'
import path from 'node:path'
import { type IpcMain, shell } from 'electron'
import type { ArchivedSessionItem, ArchiveSessionsResult, OutputLine } from '../../src/lib/ipc'
import {
  archiveSessionsRequestSchema,
  deleteSessionRequestSchema,
  deleteSessionsRequestSchema,
  IPC,
  unarchiveSessionsRequestSchema,
} from '../../src/lib/ipc'
import {
  containsTraversal,
  pathIsInside,
  pathsMatch,
  projectDisplayName,
  readSessionWorkspace,
} from './archivePaths'

interface SessionArchiveIpcDeps {
  ipcMain: IpcMain
  getAgentDir: () => string
  getActiveSessionFile: () => string | null
  getActiveCwd: () => string | null
  getProjectPath: (sessionPath: string) => string | null
  isProtectedSession?: (sessionPath: string) => boolean
  startSession: (cwd: string) => Promise<void>
  refreshSessionIndex: () => Promise<void>
  emitOutputLine: (line: OutputLine) => void
}

export function registerSessionArchiveIpc(deps: SessionArchiveIpcDeps): void {
  deps.ipcMain.handle(
    IPC.ARCHIVE_SESSIONS,
    async (_event, raw: unknown): Promise<ArchiveSessionsResult> => {
      const { paths } = archiveSessionsRequestSchema.parse(raw)
      let archived = 0
      let skipped = 0
      const sessionsDir = path.resolve(deps.getAgentDir(), 'sessions')
      const realSessionsDir = fs.existsSync(sessionsDir)
        ? fs.realpathSync.native(sessionsDir)
        : sessionsDir
      const outcomes: ArchiveSessionsResult['outcomes'] = []
      const protectedPaths = new Set(
        paths.filter((sessionPath) => deps.isProtectedSession?.(sessionPath))
      )

      const activeFile = deps.getActiveSessionFile()
      const activeCwd = deps.getActiveCwd()
      const willArchiveActive =
        activeFile != null &&
        paths.some(
          (candidate) => !protectedPaths.has(candidate) && pathsMatch(candidate, activeFile)
        )
      let activeReplacementFailed = willArchiveActive
      if (willArchiveActive && activeCwd) {
        try {
          await deps.startSession(activeCwd)
          activeReplacementFailed = false
        } catch (error) {
          activeReplacementFailed = true
          deps.emitOutputLine({
            level: 'warn',
            text: `[archive] active session replacement failed: ${String(error)}`,
            ts: Date.now(),
          })
        }
      }

      for (const filePath of paths) {
        if (protectedPaths.has(filePath)) {
          skipped++
          outcomes.push({
            path: filePath,
            status: 'skipped',
            reason: 'special_session',
            projectPath: null,
            projectName: null,
          })
          continue
        }
        const resolved = path.resolve(filePath)
        if (activeReplacementFailed && activeFile && pathsMatch(resolved, activeFile)) {
          skipped++
          outcomes.push({
            path: filePath,
            status: 'skipped',
            reason: 'active_replacement_failed',
            projectPath: null,
            projectName: null,
          })
          continue
        }
        if (containsTraversal(filePath)) {
          skipped++
          outcomes.push({
            path: filePath,
            status: 'skipped',
            reason: 'path_traversal',
            projectPath: null,
            projectName: null,
          })
          continue
        }
        if (resolved.endsWith('.jsonl.archived')) {
          skipped++
          outcomes.push({
            path: filePath,
            status: 'skipped',
            reason: 'already_archived',
            projectPath: null,
            projectName: null,
          })
          continue
        }
        if (!resolved.endsWith('.jsonl') || !pathIsInside(sessionsDir, resolved)) {
          skipped++
          outcomes.push({
            path: filePath,
            status: 'skipped',
            reason: 'outside_sessions_directory',
            projectPath: null,
            projectName: null,
          })
          continue
        }
        try {
          const stat = fs.lstatSync(resolved)
          if (stat.isSymbolicLink()) throw new Error('symlink_escape')
          if (!stat.isFile()) throw new Error('not_a_file')
          const realFile = fs.realpathSync.native(resolved)
          if (!pathIsInside(realSessionsDir, realFile)) throw new Error('symlink_escape')
          const projectPath = deps.getProjectPath(resolved) ?? readSessionWorkspace(resolved)
          fs.renameSync(resolved, `${resolved}.archived`)
          archived++
          outcomes.push({
            path: filePath,
            status: 'archived',
            reason: null,
            projectPath,
            projectName: projectDisplayName(projectPath),
          })
        } catch (err) {
          skipped++
          const reason =
            err instanceof Error && 'code' in err && err.code === 'ENOENT'
              ? 'missing'
              : err instanceof Error
                ? err.message
                : String(err)
          outcomes.push({
            path: filePath,
            status: 'skipped',
            reason,
            projectPath: null,
            projectName: null,
          })
          deps.emitOutputLine({
            level: 'warn',
            text: `[archive] rename failed: ${String(err)}`,
            ts: Date.now(),
          })
        }
      }

      await deps.refreshSessionIndex()
      return { archived, skipped, outcomes }
    }
  )

  deps.ipcMain.handle(IPC.LIST_ARCHIVED_SESSIONS, (): ArchivedSessionItem[] => {
    const sessionsDir = path.join(deps.getAgentDir(), 'sessions')
    const results: ArchivedSessionItem[] = []

    let subdirs: string[]
    try {
      subdirs = fs.readdirSync(sessionsDir)
    } catch {
      return []
    }

    for (const dirName of subdirs) {
      const dirPath = path.join(sessionsDir, dirName)
      let stat: fs.Stats
      try {
        stat = fs.statSync(dirPath)
      } catch {
        continue
      }
      if (!stat.isDirectory()) continue

      let files: string[]
      try {
        files = fs.readdirSync(dirPath)
      } catch {
        continue
      }

      for (const file of files) {
        if (!file.endsWith('.jsonl.archived')) continue
        const archivedPath = path.join(dirPath, file)
        const originalPath = archivedPath.slice(0, -'.archived'.length)
        const sessionWorkspace = readSessionWorkspace(archivedPath)
        const projectPath = deps.getProjectPath(originalPath) ?? sessionWorkspace
        let mtime = 0
        try {
          mtime = fs.statSync(archivedPath).mtimeMs
        } catch {
          /* ignore */
        }
        results.push({
          archivedPath,
          originalPath,
          projectPath,
          workspaceName: projectDisplayName(projectPath) ?? dirName,
          archivedAt: mtime,
        })
      }
    }

    return results.sort((a, b) => b.archivedAt - a.archivedAt)
  })

  deps.ipcMain.handle(IPC.UNARCHIVE_SESSIONS, async (_event, raw: unknown): Promise<void> => {
    const { paths } = unarchiveSessionsRequestSchema.parse(raw)
    for (const archivedPath of paths) {
      if (!archivedPath.endsWith('.jsonl.archived')) continue
      const originalPath = archivedPath.slice(0, -'.archived'.length)
      try {
        fs.renameSync(archivedPath, originalPath)
      } catch {
        /* skip */
      }
    }
    await deps.refreshSessionIndex()
  })

  deps.ipcMain.handle(
    IPC.DELETE_SESSIONS,
    async (_event, raw: unknown): Promise<{ deleted: number; failed: number }> => {
      const { paths } = deleteSessionsRequestSchema.parse(raw)
      const sessionsDir = path.resolve(deps.getAgentDir(), 'sessions')
      const realSessionsDir = fs.existsSync(sessionsDir)
        ? fs.realpathSync(sessionsDir)
        : sessionsDir
      let deleted = 0
      let failed = 0

      for (const submittedPath of paths) {
        const filePath = path.resolve(submittedPath)
        try {
          if (!filePath.endsWith('.jsonl.archived') || !pathIsInside(sessionsDir, filePath)) {
            failed++
            continue
          }

          const stat = fs.lstatSync(filePath)
          if (!stat.isFile()) {
            failed++
            continue
          }

          const realFilePath = fs.realpathSync(filePath)
          if (!pathIsInside(realSessionsDir, realFilePath)) {
            failed++
            continue
          }

          await shell.trashItem(filePath)
          deleted++
        } catch (err) {
          console.warn(`[delete-sessions] failed to trash ${filePath}: ${String(err)}`)
          failed++
        }
      }
      await deps.refreshSessionIndex()
      return { deleted, failed }
    }
  )

  deps.ipcMain.handle(
    IPC.DELETE_SESSION,
    async (_event, raw: unknown): Promise<{ deleted: number; failed: number }> => {
      const { path: sessionPath } = deleteSessionRequestSchema.parse(raw)
      const sessionsDir = path.resolve(deps.getAgentDir(), 'sessions')
      let deleted = 0
      let failed = 0

      try {
        const filePath = path.resolve(sessionPath)
        if (!pathIsInside(sessionsDir, filePath) || !fs.lstatSync(filePath).isFile()) {
          failed++
        } else if (filePath.endsWith('.jsonl.archived')) {
          await shell.trashItem(filePath)
          deleted++
        } else if (filePath.endsWith('.jsonl')) {
          const archivedPath = `${filePath}.archived`
          fs.renameSync(filePath, archivedPath)
          await shell.trashItem(archivedPath)
          deleted++
        } else {
          failed++
        }
      } catch (err) {
        console.warn(`[delete-session] failed to delete ${sessionPath}: ${String(err)}`)
        failed++
      }
      await deps.refreshSessionIndex()
      return { deleted, failed }
    }
  )
}
