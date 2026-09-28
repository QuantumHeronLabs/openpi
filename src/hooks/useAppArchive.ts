import { createSignal } from 'solid-js'

interface ArchivePending {
  label: string
  paths: string[]
}

export function useAppArchive() {
  let archiveTrigger: HTMLElement | null = null
  const [showArchived, setShowArchived] = createSignal(false)
  const [archivedSessions, setArchivedSessions] = createSignal<
    import('../lib/ipc').ArchivedSessionItem[]
  >([])
  const [pinnedSessions, setPinnedSessions] = createSignal<Set<string>>(new Set())
  const [archivePending, setArchivePending] = createSignal<ArchivePending | null>(null)
  const [archiveSkipConfirm, setArchiveSkipConfirm] = createSignal(false)
  const [archiveError, setArchiveError] = createSignal<string | null>(null)
  const [archiveBusy, setArchiveBusy] = createSignal(false)

  const loadArchivedSessions = async () => {
    const items = await window.openpi.listArchivedSessions()
    setArchivedSessions(items)
  }

  const handleToggleArchived = () => {
    const next = !showArchived()
    setShowArchived(next)
    if (next) {
      void loadArchivedSessions()
    }
  }

  const handleUnarchiveSession = async (archivedPath: string) => {
    await window.openpi.unarchiveSessions([archivedPath])
    void loadArchivedSessions()
  }

  const handleDeleteArchivedSession = async (archivedPath: string) => {
    const confirmed = window.confirm(
      'Permanently delete this archived session?\n\nIt will be moved to the system Trash when possible.'
    )
    if (!confirmed) return

    const result = await window.openpi.deleteSessions([archivedPath])
    void loadArchivedSessions()
    if (result.failed > 0) {
      window.alert(
        'OpenPi could not delete this archived session. It may have already moved or be protected.'
      )
    }
  }

  const togglePinSession = (path: string) => {
    setPinnedSessions((prev) => {
      const next = new Set(prev)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      void window.openpi.setPref('pinned_sessions', JSON.stringify([...next]))
      return next
    })
  }

  const archive = async (paths: string[]) => {
    try {
      setArchiveBusy(true)
      setArchiveError(null)
      const result = await window.openpi.archiveSessions(paths)
      if (result.skipped > 0) {
        const reasons = result.outcomes
          .filter((outcome) => outcome.status === 'skipped')
          .map((outcome) => outcome.reason ?? outcome.path)
          .join('\n')
        setArchiveError(
          `OpenPi archived ${result.archived} chat(s) but skipped ${result.skipped}.\n${reasons}`
        )
      }
      await loadArchivedSessions()
      return result
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause)
      setArchiveError(`OpenPi could not archive these chats: ${message}`)
      return null
    } finally {
      setArchiveBusy(false)
    }
  }

  const handleArchiveSession = async (path: string) => {
    if (pinnedSessions().has(path)) {
      setPinnedSessions((prev) => {
        const next = new Set(prev)
        next.delete(path)
        void window.openpi.setPref('pinned_sessions', JSON.stringify([...next]))
        return next
      })
    }
    await archive([path])
  }

  const handleArchiveGroup = (label: string, paths: string[]) => {
    archiveTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
    if (archiveSkipConfirm()) {
      void archive(paths).then((result) => {
        if (!result || result.skipped > 0) setArchivePending({ label, paths })
      })
      return
    }
    setArchivePending({ label, paths })
  }

  const closeArchiveDialog = () => {
    setArchivePending(null)
    queueMicrotask(() => archiveTrigger?.focus())
  }

  const handleArchiveConfirm = async (skipNext: boolean) => {
    const pending = archivePending()
    if (!pending) return
    if (skipNext) {
      setArchiveSkipConfirm(true)
      void window.openpi.setPref('archive_skip_confirm', 'true')
    }
    const result = await archive(pending.paths)
    if (result && result.skipped === 0) closeArchiveDialog()
  }

  const handleNewSessionIn = (workspacePath: string) => {
    void window.openpi.newSession(workspacePath)
  }

  const loadPersistedPrefs = () => {
    window.openpi
      .getPref('pinned_sessions')
      .then((v) => {
        if (v) {
          try {
            setPinnedSessions(new Set(JSON.parse(v) as string[]))
          } catch {
            /* ignore */
          }
        }
      })
      .catch(() => {})

    window.openpi
      .getPref('archive_skip_confirm')
      .then((v) => {
        if (v === 'true') setArchiveSkipConfirm(true)
      })
      .catch(() => {})
  }

  return {
    showArchived,
    archivedSessions,
    pinnedSessions,
    archivePending,
    archiveSkipConfirm,
    archiveError,
    archiveBusy,
    setShowArchived,
    setArchivedSessions,
    setPinnedSessions,
    setArchivePending,
    setArchiveSkipConfirm,
    setArchiveError,
    loadArchivedSessions,
    handleToggleArchived,
    handleUnarchiveSession,
    handleDeleteArchivedSession,
    togglePinSession,
    handleArchiveSession,
    handleArchiveGroup,
    handleArchiveConfirm,
    closeArchiveDialog,
    handleNewSessionIn,
    loadPersistedPrefs,
  }
}
