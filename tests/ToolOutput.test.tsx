import { cleanup, fireEvent, render, screen } from '@solidjs/testing-library'
import { afterEach, describe, expect, it } from 'vitest'
import { TOOL_OUTPUT_TAIL_CHARS, ToolOutput } from '../src/components/conversation/ToolOutput'

afterEach(() => cleanup())

describe('ToolOutput', () => {
  it('renders ordinary output unchanged', () => {
    render(() => <ToolOutput output="focused output" />)

    expect(screen.getByText('focused output')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Show full output' })).toBeNull()
  })

  it('keeps a bounded recent tail until the owner asks for the full log', async () => {
    const prefix = 'old-output-marker\n'
    const tail = 'latest-failure-marker'
    const output = `${prefix}${'x'.repeat(TOOL_OUTPUT_TAIL_CHARS)}${tail}`
    render(() => <ToolOutput output={output} />)

    expect(screen.queryByText(/old-output-marker/)).toBeNull()
    expect(screen.getByText(/latest-failure-marker/)).toBeTruthy()
    expect(screen.getByText(/earlier characters hidden for responsiveness/)).toBeTruthy()

    await fireEvent.click(screen.getByRole('button', { name: 'Show full output' }))

    expect(screen.getByText(/old-output-marker/)).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Show recent output' })).toBeTruthy()
  })
})
