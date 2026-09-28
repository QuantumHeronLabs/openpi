import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Project } from '../src/components/sidebar/Project'
import type { SidebarProjectView } from '../src/lib/sidebarView'

afterEach(() => cleanup())

const project: SidebarProjectView = {
  path: 'C:/repo',
  displayName: 'OpenPi',
  threads: [],
  containsActive: false,
  location: undefined,
  connectionLabel: null,
  connectionStatus: null,
  executionMode: null,
  companion: undefined,
  attentionLabel: null,
}

function renderProject() {
  return render(() => (
    <Project
      project={project}
      expanded
      selected
      activeSessionPath={null}
      runningSessionPaths={new Set()}
      onToggle={vi.fn()}
      onSelectProject={vi.fn()}
      onSelectSession={vi.fn()}
      pinnedSessionPaths={new Set()}
      onNewSession={vi.fn()}
      onArchive={vi.fn()}
      onArchiveSession={vi.fn()}
      onTogglePinSession={vi.fn()}
      onRenameSession={vi.fn()}
    />
  ))
}

describe('Project navigator interactions', () => {
  it('keeps selected styling separate from active-chat styling', () => {
    const { container } = renderProject()
    const section = container.querySelector('.navigator-project')

    expect(section?.classList.contains('is-selected-project')).toBe(true)
    expect(section?.classList.contains('is-active-project')).toBe(false)
    expect(screen.getByRole('button', { name: 'Select OpenPi' }).getAttribute('aria-current')).toBe(
      'location'
    )
  })

  it('routes disclosure clicks without selecting the project', () => {
    const onToggle = vi.fn()
    const onSelectProject = vi.fn()
    render(() => (
      <Project
        project={project}
        expanded
        selected={false}
        activeSessionPath={null}
        runningSessionPaths={new Set()}
        onToggle={onToggle}
        onSelectProject={onSelectProject}
        onSelectSession={vi.fn()}
        pinnedSessionPaths={new Set()}
        onNewSession={vi.fn()}
        onArchive={vi.fn()}
        onArchiveSession={vi.fn()}
        onTogglePinSession={vi.fn()}
        onRenameSession={vi.fn()}
      />
    ))

    fireEvent.click(screen.getByRole('button', { name: 'Collapse OpenPi chats' }))

    expect(onToggle).toHaveBeenCalledTimes(1)
    expect(onSelectProject).not.toHaveBeenCalled()
  })

  it('selects a project without selecting a chat', () => {
    const onSelectProject = vi.fn()
    const onSelectSession = vi.fn()
    render(() => (
      <Project
        project={project}
        expanded
        selected={false}
        activeSessionPath={null}
        runningSessionPaths={new Set()}
        onToggle={vi.fn()}
        onSelectProject={onSelectProject}
        onSelectSession={onSelectSession}
        pinnedSessionPaths={new Set()}
        onNewSession={vi.fn()}
        onArchive={vi.fn()}
        onArchiveSession={vi.fn()}
        onTogglePinSession={vi.fn()}
        onRenameSession={vi.fn()}
      />
    ))

    fireEvent.click(screen.getByRole('button', { name: 'Select OpenPi' }))

    expect(onSelectProject).toHaveBeenCalledTimes(1)
    expect(onSelectSession).not.toHaveBeenCalled()
  })
})
