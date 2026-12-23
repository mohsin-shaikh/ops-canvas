import { Button } from "@ui-sdk/react/button"
import { Input } from "@ui-sdk/react/input"
import { useState } from "react"
import { isJobActive, type RunnerJob } from "../../lib/agent-actions"

export interface AgentBarProps {
  job: RunnerJob
  targetCount: number
  onRun(prompt: string): void
  onPause(): void
  onResume(): void
  onStop(): void
  onDismiss(): void
}

export function isAgentBarVisible(job: RunnerJob, targetCount: number) {
  return targetCount > 0 || job.status !== "idle"
}

const cells = (n: number) => `${n} ${n === 1 ? "cell" : "cells"}`

// Announced on status changes only, so filling doesn't read out every cell.
function announcement({ status, filled, total }: RunnerJob) {
  if (status === "thinking") return "Agent is working."
  if (status === "running") return `Filling ${cells(total)}.`
  if (status === "paused") return "Agent paused."
  if (status === "done") return `Done. ${filled} of ${total} cells filled.`
  return ""
}

export const button =
  "inline-flex h-7 items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 font-medium whitespace-nowrap hover:bg-canvas disabled:cursor-default disabled:text-muted disabled:hover:bg-surface"

export function AgentBar(props: AgentBarProps) {
  const { job, targetCount } = props
  const [prompt, setPrompt] = useState("")
  const active = isJobActive(job)

  return (
    <>
      <div role="status" className="sr-only">
        {announcement(job)}
      </div>
      {isAgentBarVisible(job, targetCount) && (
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
              if (!active && targetCount && prompt.trim()) props.onRun(prompt.trim())
            }}
          >
            <Input
              aria-label="Instruction for the agent"
              placeholder="Categorize these rows, flag anything over $5,000, and draft a follow-up action"
              value={prompt}
              onValueChange={setPrompt}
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
            <span>{cells(targetCount)} selected</span>
            <span className="flex-1" />
            {job.status === "thinking" && <span>Waiting for the agent…</span>}
            {job.status !== "idle" && job.status !== "thinking" && job.total > 0 && (
              <span className="tabular-nums text-ink">
                {job.filled} / {job.total} cells filled
              </span>
            )}
            {job.status === "done" && job.total === 0 && !job.skipped && (
              <span>No changes for the selected cells.</span>
            )}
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
        </section>
      )}
    </>
  )
}
