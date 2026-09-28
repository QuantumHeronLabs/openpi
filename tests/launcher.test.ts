import { describe, expect, it } from 'vitest'
import {
  expandLauncherArguments,
  launchLauncher,
  listLaunchers,
} from '../electron/services/launcher'

describe('system launchers', () => {
  it('expands workspace tokens without interpreting shell syntax', () => {
    const result = expandLauncherArguments(
      {
        id: 'custom-editor',
        label: 'Custom editor',
        executable: 'C:\\Tools\\editor.exe',
        arguments: ['--folder', '{workspace}', '$(not-a-shell-command)'],
      },
      'C:\\Code\\space folder'
    )

    expect(result).toEqual(['--folder', 'C:\\Code\\space folder', '$(not-a-shell-command)'])
  })

  it('includes an available custom launcher in the detected menu', () => {
    const launchers = listLaunchers([
      {
        id: 'node-launcher',
        label: 'Node',
        executable: process.execPath,
        arguments: ['{workspace}'],
      },
    ])

    expect(launchers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'node-launcher', source: 'custom', available: true }),
      ])
    )
  })

  it('refuses to launch a local application for a remote workspace', () => {
    const custom = {
      id: 'node-launcher',
      label: 'Node',
      executable: process.execPath,
      arguments: ['{workspace}'],
    }

    expect(() => launchLauncher(custom.id, 'ssh://connection/repository', [custom])).toThrow(
      'Local applications cannot open a remote workspace.'
    )
  })
})
