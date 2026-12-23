import { Button } from "@ui-sdk/react/button"
import { Input } from "@ui-sdk/react/input"
import { useState } from "react"
import { isJobActive, type JobKind, type RunnerJob } from "../../lib/agent-actions"

export interface AgentBarProps {
  job: RunnerJob
  /** Which tab's instruction is being typed. */
  mode: JobKind
  visible: boolean
  /** Cells to fill, or blocks to schedule. */
  targetCount: number
  /** Selected blocks; 0 on the timeline means all of them. */
  selectedCount: number
  pendingCount: number
  canUndo: boolean
  /** Result of the last review action, shown briefly. */
  notice: string
  onApproveAll(): void
  onUndo(): void
  onRun(prompt: string): void
  onPause(): void
  onResume(): void
  onStop(): void
  onDismiss(): void
}

export function isAgentBarVisible(job: RunnerJob, targetCount: number) {
  return targetCount > 0 || job.status !== "idle"
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`
const cells = (n: number) => count(n, "cell")

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform)
export const undoShortcut = isMac ? "⌘Z" : "Ctrl+Z"

const placeholders: Record<JobKind, string> = {
  fill: "Categorize these rows, flag anything over $5,000, and draft a follow-up action",
  timeline: "Push all overdue follow-ups from today to Thursday",
}

// Announced on status changes only, so filling doesn't read out every cell.
function announcement({ kind, status, filled, total, note }: RunnerJob) {
  const timeline = kind === "timeline"
  if (status === "thinking") return "Agent is working."
  if (status === "running") return timeline ? `Applying ${count(total, "change")}.` : `Filling ${cells(total)}.`
  if (status === "paused") return "Agent paused."
  if (status === "done")
    return note ?? `Done. ${filled} of ${total} ${timeline ? "changes applied" : "cells filled"}.`
  return ""
}

export const button =
  "inline-flex h-7 items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 font-medium whitespace-nowrap hover:bg-canvas disabled:cursor-default disabled:text-muted disabled:hover:bg-surface"

export function AgentBar(props: AgentBarProps) {
  const { job, mode, targetCount, selectedCount, pendingCount, canUndo, notice } = props
  // Each tab keeps its own text. `submitted`: unchanged since it was sent, so
  // Cmd+Z in the input undoes the run instead of the typing.
  const [drafts, setDrafts] = useState({
    fill: { text: "", submitted: false },
    timeline: { text: "", submitted: false },
  })
  const { text: prompt, submitted } = drafts[mode]
  const setDraft = (text: string, submitted: boolean) =>
    setDrafts((current) => ({ ...current, [mode]: { text, submitted } }))
  const active = isJobActive(job)
  const review = pendingCount > 0 || canUndo || notice !== ""

  return (
    <>
      <div role="status" className="sr-only">
        {announcement(job)}
      </div>
      <div role="status" className="sr-only">
        {notice}
      </div>
      {props.visible && (
        <section
          aria-label="Agent"
          className="absolute bottom-3 left-1/2 z-20 w-[min(720px,calc(100%-24px))] -translate-x-1/2 rounded-lg border border-line bg-surface p-2 shadow-lg"
        >
          {job.status === "error" && (
            <p role="alert" className="mb-2 px-1 text-red-700">
              {job.error}
            </p>
          )}
          <form
            className="flex items-center gap-2"
            onSubmit={(event) => {
              event.preventDefault()
              if (active || !targetCount || !prompt.trim()) return
              setDraft(prompt, true)
              props.onRun(prompt.trim())
            }}
          >
            <Input
              aria-label="Instruction for the agent"
              placeholder={placeholders[mode]}
              value={prompt}
              onValueChange={(next) => setDraft(next, false)}
              data-undo-run={submitted ? "" : undefined}
              className="h-7 min-w-0 flex-1 rounded-md border border-line px-2 placeholder:text-muted"
            />
            <Button
              type="submit"
              disabled={active || !targetCount || !prompt.trim()}
              className={`${button} border-accent! bg-accent! text-white disabled:border-line! disabled:bg-canvas! disabled:text-muted`}
            >
              Run
            </Button>
          </form>
          <div className="mt-1.5 flex min-h-7 items-center gap-2 px-1 text-muted">
            <span>
              {mode === "fill"
                ? `${cells(targetCount)} selected`
                : selectedCount
                  ? `${count(selectedCount, "block")} selected`
                  : `All ${count(targetCount, "block")}`}
            </span>
            <span className="flex-1" />
            {job.status === "thinking" && <span>Waiting for the agent…</span>}
            {job.status !== "idle" && job.status !== "thinking" && job.total > 0 && (
              <span className="tabular-nums text-ink">
                {job.filled} / {job.total} {job.kind === "timeline" ? "changes applied" : "cells filled"}
              </span>
            )}
            {job.note && <span className="text-ink">{job.note}</span>}
            {job.missing > 0 && <span>{job.missing} got no value</span>}
            {job.skipped > 0 && <span>{job.skipped} skipped (edited by you)</span>}
            {active ? (
              <>
                <Button className={button} onClick={job.status === "paused" ? props.onResume : props.onPause}>
                  {job.status === "paused" ? "Resume" : "Pause"}
                </Button>
                <Button className={button} onClick={props.onStop}>
                  Stop
                </Button>
              </>
            ) : (
              job.status !== "idle" && (
                <Button className={button} onClick={props.onDismiss}>
                  Dismiss
                </Button>
              )
            )}
          </div>
          {review && (
            <div className="mt-1.5 flex min-h-7 items-center gap-2 border-t border-line px-1 pt-1.5">
              {pendingCount > 0 && (
                <span className="font-medium tabular-nums">{count(pendingCount, "change")} to review</span>
              )}
              {/* Announced by the live region above. */}
              <span aria-hidden="true" className="text-muted">
                {notice}
              </span>
              <span className="flex-1" />
              {pendingCount > 0 && (
                <Button className={button} onClick={props.onApproveAll}>
                  Approve all
                </Button>
              )}
              {canUndo && (
                <Button className={button} aria-keyshortcuts="Meta+Z Control+Z" onClick={props.onUndo}>
                  Undo last run
                  <kbd aria-hidden="true" className="font-sans font-normal text-muted">
                    {undoShortcut}
                  </kbd>
                </Button>
              )}
            </div>
          )}
        </section>
      )}
    </>
  )
}
