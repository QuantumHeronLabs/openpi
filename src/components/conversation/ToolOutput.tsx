import { type Component, createMemo, createSignal, Show } from 'solid-js'

export const TOOL_OUTPUT_TAIL_CHARS = 64 * 1024

interface ToolOutputProps {
  output: string
}

export const ToolOutput: Component<ToolOutputProps> = (props) => {
  const [showFull, setShowFull] = createSignal(false)
  const omittedChars = createMemo(() => Math.max(0, props.output.length - TOOL_OUTPUT_TAIL_CHARS))
  const visibleOutput = createMemo(() =>
    omittedChars() > 0 && !showFull() ? props.output.slice(-TOOL_OUTPUT_TAIL_CHARS) : props.output
  )

  return (
    <>
      <Show when={omittedChars() > 0}>
        <div class="tool-output-limit">
          <span>
            {showFull()
              ? `Showing all ${props.output.length.toLocaleString()} characters.`
              : `${omittedChars().toLocaleString()} earlier characters hidden for responsiveness.`}
          </span>
          <button type="button" onClick={() => setShowFull((current) => !current)}>
            {showFull() ? 'Show recent output' : 'Show full output'}
          </button>
        </div>
      </Show>
      <pre>{visibleOutput()}</pre>
    </>
  )
}
