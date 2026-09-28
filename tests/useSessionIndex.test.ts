import { createRoot } from 'solid-js'
import { describe, expect, it, vi } from 'vitest'
import { useSessionIndex } from '../src/hooks/useSessionIndex'

describe('useSessionIndex', () => {
  it('reuses the project catalog when selecting another workspace', async () => {
    const getWorkspaces = vi.fn().mockResolvedValue([
      {
        path: 'C:\\workspaces\\alpha',
        displayName: 'alpha',
        lastOpenedAt: null,
        sessionCount: 0,
      },
      {
        path: 'C:\\workspaces\\beta',
        displayName: 'beta',
        lastOpenedAt: null,
        sessionCount: 0,
      },
    ])
    const getSessions = vi.fn().mockResolvedValue([])
    Object.defineProperty(window, 'openpi', {
      configurable: true,
      value: { getSessions, getWorkspaces },
    })

    await new Promise<void>((resolve, reject) => {
      createRoot((dispose) => {
        const index = useSessionIndex(() => null)
        void index
          .loadSessionIndex('C:\\workspaces\\alpha')
          .then(async () => {
            expect(getSessions).toHaveBeenCalledTimes(3)
            getSessions.mockClear()
            getWorkspaces.mockClear()

            await index.selectWorkspace('C:\\workspaces\\beta')

            expect(getWorkspaces).not.toHaveBeenCalled()
            expect(getSessions).toHaveBeenCalledOnce()
            expect(getSessions).toHaveBeenCalledWith(
              expect.objectContaining({ workspacePath: 'C:\\workspaces\\beta' })
            )
            dispose()
            resolve()
          })
          .catch(reject)
      })
    })
  })
})
