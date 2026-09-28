export interface MobileWorkspaceShutdownTarget {
  close(): Promise<void>
}

export interface MobileWorkspaceStoreTarget {
  close(): void
}

/** Preserves source-cleanup ordering: staging is settled before its durable store is closed. */
export async function closeMobileWorkspaceBeforeStore(
  workspace: MobileWorkspaceShutdownTarget | null,
  store: MobileWorkspaceStoreTarget | null
): Promise<void> {
  try {
    await workspace?.close()
  } finally {
    store?.close()
  }
}
