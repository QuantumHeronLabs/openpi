import {
  CirclePause,
  CirclePlay,
  GitBranch,
  LoaderCircle,
  Merge,
  Square,
  TriangleAlert,
} from 'lucide-solid'
import { createEffect, createSignal, For, onCleanup, onMount, Show } from 'solid-js'
import type { RunState } from '../lib/runs'
import { StatusMark, type StatusMarkKind } from './companion/StatusMark'
import { PulseLoader } from './pulse/PulseLoader'

interface RunCardProps {
  threadId: string | null
  workspacePath: string
}

function labelFor(run: RunState): string {
  if (run.managedTask?.state === 'approved') return 'Ready to merge'
  if (run.managedTask?.state === 'merged') return 'Merged'
  if (run.managedTask?.state === 'cleanup_needed') return 'Cleanup needed'
  if (run.managedTask?.state === 'abandoned') return 'Worktree preserved'
  if (run.lifecycle === 'waiting' && run.waitingReason === 'user_input') return 'Needs your input'
  if (run.lifecycle === 'waiting' && run.waitingReason === 'continuation_budget_exhausted')
    return 'Needs attention'
  if (run.lifecycle === 'waiting' && run.waitingReason === 'stalled') return 'Stalled'
  if (run.lifecycle === 'terminal' && run.reviewState === 'ready') return 'Ready for review'
  if (run.lifecycle === 'terminal') return run.terminalReason ?? 'Finished'
  if (run.lifecycle === 'continuation_queued') return 'Continuing'
  return run.phase ? `${run.phase[0]?.toUpperCase() ?? ''}${run.phase.slice(1)}` : run.lifecycle
}

function statusFor(run: RunState): StatusMarkKind | null {
  if (run.lifecycle === 'terminal' && run.terminalReason === 'failed') return 'error'
  if (run.lifecycle === 'waiting' && run.waitingReason === 'user_input') return 'blocked'
  if (run.lifecycle === 'terminal' && run.reviewState === 'ready') return 'review'
  if (run.recoveryNotice || run.lifecycle === 'waiting') return 'warning'
  if (run.lifecycle === 'terminal') return 'success'
  return null
}

function canGenerateLearnings(run: RunState): boolean {
  return (
    run.executionMode === 'local' &&
    run.lifecycle === 'terminal' &&
    run.terminalReason === 'completed' &&
    run.reviewState === 'accepted' &&
    Boolean(run.managedTask?.approvedHeadSha && run.gitReceipt?.headSha) &&
    run.managedTask?.approvedHeadSha === run.gitReceipt?.headSha &&
    run.outcome?.verification?.some(
      (check) => check.result === 'passed' && check.evidenceToolCallId
    ) === true &&
    !run.outcome?.verification?.some(
      (check) => check.result === 'failed' || check.result === 'not_run'
    )
  )
}

function approvalBlocker(run: RunState): string | null {
  const receipt = run.gitReceipt
  if (!receipt) return 'Checking the task worktree receipt…'
  if (receipt.dirtyFiles.length)
    return `${receipt.dirtyFiles.length} uncommitted task file(s). Commit them before approval.`
  if (receipt.commitsAhead === 0) return 'The task branch has no commit beyond its base commit.'
  if (!receipt.headSha) return 'The task commit receipt is unavailable. Refresh task status.'
  return null
}

export function RunCard(props: RunCardProps) {
  const [run, setRun] = createSignal<RunState | null>(null)
  const [answer, setAnswer] = createSignal('')
  const [request, setRequest] = createSignal('')
  const [error, setError] = createSignal<string | null>(null)
  let cardElement: HTMLElement | undefined

  const refresh = async () => {
    if (!props.threadId || !props.workspacePath) return setRun(null)
    const runs = await window.openpi.listRuns(props.workspacePath)
    setRun(runs.find((item) => item.threadId === props.threadId) ?? null)
  }

  onMount(() => {
    void refresh()
    const unsubscribe = window.openpi.onRunChanged((next) => {
      if (next.threadId === props.threadId) setRun(next)
    })
    const focus = () => cardElement?.focus()
    document.addEventListener('openpi:focus-run', focus)
    onCleanup(() => {
      unsubscribe()
      document.removeEventListener('openpi:focus-run', focus)
    })
  })
  createEffect(() => {
    props.threadId
    props.workspacePath
    void refresh()
  })

  const invoke = async (action: () => Promise<RunState>) => {
    try {
      setError(null)
      setRun(await action())
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  const archiveChat = (sessionPath: string | null) => {
    if (!sessionPath) return
    document.dispatchEvent(
      new CustomEvent('openpi:archive-session', {
        detail: { path: sessionPath, label: 'Run chat' },
      })
    )
  }

  createEffect(() => {
    const current = run()
    if (
      !current?.managedTask ||
      current.reviewState !== 'ready' ||
      current.gitReceipt ||
      current.managedTask.state === 'cleaned'
    )
      return
    void invoke(() => window.openpi.refreshRunReceipt(current.id, current.stateVersion))
  })

  return (
    <Show when={run()} keyed>
      {(active) => (
        <section
          ref={cardElement}
          class="run-card"
          aria-label="Experimental Run status"
          tabIndex={-1}
        >
          <header>
            <span class="run-card-title">
              <Show
                when={statusFor(active)}
                fallback={
                  active.lifecycle === 'active' ? (
                    <PulseLoader phase="operation" compact />
                  ) : (
                    <LoaderCircle size={15} />
                  )
                }
              >
                {(kind) => <StatusMark kind={kind()} decorative />}
              </Show>
              Run <em>Experimental</em>
            </span>
            <strong>{labelFor(active)}</strong>
          </header>
          <p>
            {active.executionMode === 'ssh-workspace'
              ? 'Local models · SSH workspace'
              : active.executionMode === 'persistent-runner'
                ? 'Remote models · Persistent runner'
                : 'Local models · This PC'}
            {' · '} {active.continuationCountThisCycle}/{active.maxContinuationsThisCycle}{' '}
            continuations
          </p>
          <Show when={active.managedTask}>
            {(task) => (
              <div class="run-card-task">
                <span>
                  <GitBranch size={14} /> {task().branch}
                </span>
                <span>Task {task().taskId}</span>
                <Show when={task().environmentWarnings.length > 0}>
                  <small>Local env files are not copied</small>
                </Show>
              </div>
            )}
          </Show>
          <Show when={Object.values(active.activeTools).length > 0}>
            <div class="run-card-tools">
              <For each={Object.values(active.activeTools)}>
                {(tool) => <span>{tool.label ?? tool.toolName}</span>}
              </For>
            </div>
          </Show>
          <Show when={active.lastCheckpoint}>
            {(checkpoint) => <p class="run-card-checkpoint">{checkpoint().summary}</p>}
          </Show>
          <Show when={active.outcome?.verification?.length}>
            <div class="run-card-checkpoint">
              <strong>Verification</strong>
              <For each={active.outcome?.verification ?? []}>
                {(check) => (
                  <p>
                    {check.result} · {check.label}
                  </p>
                )}
              </For>
            </div>
          </Show>
          <Show when={active.recoveryNotice}>
            <p class="run-card-notice">
              <StatusMark kind="warning" decorative /> <TriangleAlert size={14} />{' '}
              {active.recoveryNotice}
            </p>
          </Show>
          <Show when={active.pendingInput}>
            {(input) => (
              <div class="run-card-input">
                <strong>
                  <StatusMark kind="blocked" decorative /> {input().question}
                </strong>
                <p>{input().reason}</p>
                <div class="run-card-options">
                  <For each={input().options ?? []}>
                    {(option) => (
                      <button type="button" onClick={() => setAnswer(option.label)}>
                        {option.label}
                      </button>
                    )}
                  </For>
                </div>
                <textarea
                  value={answer()}
                  onInput={(event) => setAnswer(event.currentTarget.value)}
                />
                <button
                  type="button"
                  disabled={!answer().trim()}
                  onClick={() =>
                    void invoke(async () => {
                      const result = await window.openpi.answerRunInput(
                        active.id,
                        answer().trim(),
                        active.stateVersion
                      )
                      setAnswer('')
                      return result
                    })
                  }
                >
                  Continue Run
                </button>
              </div>
            )}
          </Show>
          <Show when={active.reviewState === 'ready'}>
            <div class="run-card-review">
              <StatusMark kind="review" decorative />
              <button
                type="button"
                onClick={() => document.dispatchEvent(new Event('openpi:open-review'))}
              >
                Open review
              </button>
              <button
                type="button"
                disabled={Boolean(active.managedTask && approvalBlocker(active))}
                onClick={() =>
                  void invoke(() => window.openpi.acceptRunReview(active.id, active.stateVersion))
                }
              >
                Approve
              </button>
              <Show when={active.managedTask && approvalBlocker(active)}>
                {(reason) => <p class="run-card-notice">{reason()}</p>}
              </Show>
              <Show when={active.managedTask && active.gitReceipt?.dirtyFiles.length}>
                <button
                  type="button"
                  onClick={() =>
                    void invoke(() => window.openpi.commitRun(active.id, active.stateVersion))
                  }
                >
                  Commit task changes
                </button>
              </Show>
              <textarea
                placeholder="Request changes"
                value={request()}
                onInput={(event) => setRequest(event.currentTarget.value)}
              />
              <button
                type="button"
                disabled={!request().trim()}
                onClick={() =>
                  void invoke(async () => {
                    const result = await window.openpi.requestRunChanges(
                      active.id,
                      request().trim(),
                      active.stateVersion
                    )
                    setRequest('')
                    return result
                  })
                }
              >
                Request changes
              </button>
            </div>
          </Show>
          <Show when={active.managedTask?.state === 'approved'}>
            <button
              type="button"
              onClick={() =>
                void invoke(() => window.openpi.mergeRun(active.id, active.stateVersion))
              }
            >
              <Merge size={14} /> Merge approved task
            </button>
          </Show>
          <Show when={canGenerateLearnings(active)}>
            <button
              type="button"
              onClick={() =>
                void invoke(() =>
                  window.openpi.generateRunLearnings(active.id, active.stateVersion)
                )
              }
            >
              Generate learnings
            </button>
          </Show>
          <Show when={active.managedTask?.state !== 'cleaned' ? active.managedTask : null} keyed>
            {(task) => (
              <details class="run-card-task-actions">
                <summary>Task actions</summary>
                <button
                  type="button"
                  disabled={task.state === 'abandoned'}
                  onClick={() =>
                    void invoke(() => window.openpi.abandonRun(active.id, active.stateVersion))
                  }
                >
                  Abandon and preserve worktree
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void invoke(() => window.openpi.cleanupRun(active.id, active.stateVersion))
                  }
                >
                  Clean up worktree
                </button>
                <button
                  type="button"
                  disabled={!active.sessionPath}
                  onClick={() => archiveChat(active.sessionPath)}
                >
                  Archive this chat
                </button>
                <Show when={task.sourceSessionPath}>
                  {(sessionPath) => (
                    <button
                      type="button"
                      onClick={() => void window.openpi.openSession({ path: sessionPath() })}
                    >
                      Return to source chat
                    </button>
                  )}
                </Show>
              </details>
            )}
          </Show>
          <Show when={active.managedTask && active.reviewState === 'ready'}>
            <button
              type="button"
              onClick={() =>
                void invoke(() => window.openpi.refreshRunReceipt(active.id, active.stateVersion))
              }
            >
              Refresh task status
            </button>
          </Show>
          <Show when={active.lifecycle !== 'terminal'}>
            <footer>
              <button
                type="button"
                onClick={() =>
                  void invoke(() => window.openpi.pauseRun(active.id, 'now', active.stateVersion))
                }
              >
                <CirclePause size={14} /> Pause now
              </button>
              <button
                type="button"
                onClick={() =>
                  void invoke(() =>
                    window.openpi.pauseRun(active.id, 'after_tool', active.stateVersion)
                  )
                }
              >
                Pause after tool
              </button>
              <button
                type="button"
                onClick={() =>
                  void invoke(() => window.openpi.cancelRun(active.id, active.stateVersion))
                }
              >
                <Square size={14} /> End Run
              </button>
            </footer>
          </Show>
          <Show
            when={
              active.lifecycle === 'paused' ||
              active.waitingReason === 'continuation_budget_exhausted'
            }
          >
            <button
              type="button"
              onClick={() =>
                void invoke(() => window.openpi.resumeRun(active.id, active.stateVersion))
              }
            >
              <CirclePlay size={14} /> Resume
            </button>
          </Show>
          <Show when={error()}>{(message) => <p class="run-card-error">{message()}</p>}</Show>
        </section>
      )}
    </Show>
  )
}
