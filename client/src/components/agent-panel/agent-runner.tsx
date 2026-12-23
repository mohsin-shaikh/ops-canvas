import { Button } from "@ui-sdk/react/button"
import { Input } from "@ui-sdk/react/input"
import { useRef, type Dispatch, type FormEvent, type SetStateAction } from "react"
import { isJobActive, type RunnerJob, type ViewKind } from "../../lib/agent-actions"
import { isFlowActive } from "../../lib/flow-runner"
import { looksLikeSettings } from "../../lib/settings"
import type { AgentSettings } from "../../types/settings"
import type { FlowRun } from "../../types/workflow"
import { ArrowClockwiseIcon, ArrowCounterClockwiseIcon, CheckIcon, ChecksIcon, CpuIcon, FlaskIcon, PaperPlaneRightIcon, PauseIcon, PlayIcon, RowsIcon, ShieldCheckIcon, StopIcon, TrashIcon, XIcon } from "../icons"

/** One tab's prompt. `submitted`: unchanged since it was sent, so Cmd+Z in the field undoes the run. */
export interface Draft {
  text: string
  submitted: boolean
}

/** Each tab keeps its own text. The app holds these, so they survive closing the chat. */
export type Drafts = Record<ViewKind, Draft>

export const emptyDrafts: Drafts = {
  fill: { text: "", submitted: false },
  timeline: { text: "", submitted: false },
  workflow: { text: "", submitted: false },
}

export interface AgentBarProps {
  /** `top` is the bar under the header; `chat` is the same bar stacked inside the chat drawer. */
  placement?: "top" | "chat"
  drafts: Drafts
  onDraftsChange: Dispatch<SetStateAction<Drafts>>
  job: RunnerJob
  /** Which tab's instruction is being typed. */
  mode: ViewKind
  /** Cells to fill, blocks to schedule, or steps on the canvas. */
  targetCount: number
  /** Selected blocks or steps; 0 on the timeline means all of them. */
  selectedCount: number
  pendingCount: number
  canUndo: boolean
  /** A running flow holds back prompts, and its fills are controlled as part of it. */
  flow: FlowRun
  /** Off where the canvas toolbar already controls the flow. */
  showFlow: boolean
  canUndoCanvas: boolean
  /** Cmd+Z would take back a canvas change rather than a run. */
  canvasUndoNext: boolean
  /** Result of the last review action, shown briefly. */
  notice: string
  /** How many of the finished run's changes were approved automatically, and how many wait. */
  approved: string
  /** What a dry run proposes, such as "12 previewed changes"; "" when there is nothing. */
  preview: string
  /** Cmd+Z would discard the preview. */
  previewUndoNext: boolean
  /** The model's name, shown on its chip. */
  modelLabel: string
  batchSize: number
  autoApprove: boolean
  /** The setting is on: the next run only previews. */
  dryRun: boolean
  /** Fields the agent has just changed; their chips light up briefly. */
  changed: ReadonlySet<keyof AgentSettings>
  /** Whether the settings panel is open. */
  settingsOpen: boolean
  /** Opens or closes the settings panel; the chip that asked gets its focus back. */
  onOpenSettings(from: HTMLElement): void
  onToggleAutoApprove(): void
  onToggleDryRun(): void
  /** The failed job can be sent again. */
  canRetry: boolean
  onRetry(): void
  onApply(): void
  onDiscard(): void
  onApproveAll(): void
  onUndo(): void
  onUndoCanvas(): void
  onPauseFlow(): void
  onResumeFlow(): void
  onStopFlow(): void
  onRun(prompt: string): void
  onPause(): void
  onResume(): void
  onStop(): void
  onDismiss(): void
}

const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`
const cells = (n: number) => count(n, "cell")

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform)
export const undoShortcut = isMac ? "⌘Z" : "Ctrl+Z"

const placeholders: Record<ViewKind, string> = {
  fill: "Categorize these rows, flag anything over $5,000, and draft a follow-up action",
  timeline: "Push all overdue follow-ups from today to Thursday",
  workflow: "Add a filter for amounts over $10,000 before the Slack alert",
}

function progress({ kind, dry }: RunnerJob) {
  if (kind === "settings") return "settings changed"
  if (kind === "fill") return dry ? "cells previewed" : "cells filled"
  return dry ? "changes previewed" : "changes applied"
}

// Announced on status changes only, so filling doesn't read out every cell.
function announcement(job: RunnerJob, approved: string) {
  const { kind, status, filled, total, note, dry } = job
  if (status === "thinking") return "Agent is working."
  if (status === "running") {
    if (kind === "settings") return `Changing ${count(total, "setting")}.`
    if (kind !== "fill") return `${dry ? "Previewing" : "Applying"} ${count(total, "change")}.`
    return `${dry ? "Previewing" : "Filling"} ${cells(total)}.`
  }
  if (status === "paused") return "Agent paused."
  // The notice announces what a settings command changed.
  if (status === "done" && (kind !== "settings" || note))
    return [note ?? `Done. ${filled} of ${total} ${progress(job)}.`, approved && `${approved}.`]
      .filter(Boolean)
      .join(" ")
  return ""
}

export const button =
  "inline-flex h-7 items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 font-medium whitespace-nowrap hover:bg-canvas disabled:cursor-default disabled:text-muted disabled:hover:bg-surface"

const runButton =
  "inline-flex h-8 items-center gap-1.5 rounded-md border border-line bg-surface px-3 font-medium whitespace-nowrap"

const primary =
  "border-accent! bg-accent! text-white disabled:border-line! disabled:bg-canvas! disabled:text-muted"

/** A setting chip: 24px, muted until it is on. */
const chip =
  "inline-flex h-6 items-center gap-1 rounded-md border px-2 whitespace-nowrap hover:text-ink disabled:cursor-default"
// Kept apart from the "on" colours: with both on one element, the stylesheet's order would decide.
const chipOff = "border-line bg-surface text-muted"

export function AgentBar(props: AgentBarProps) {
  const { job, mode, targetCount, selectedCount, pendingCount, canUndo, notice, changed } = props
  const chat = props.placement === "chat"
  const bar = useRef<HTMLElement>(null)
  const { text: prompt, submitted } = props.drafts[mode]
  const setDraft = (text: string, submitted: boolean) =>
    props.onDraftsChange((current) => ({ ...current, [mode]: { text, submitted } }))
  const active = isJobActive(job)
  const flowing = isFlowActive(props.flow)
  const flowShown = flowing && props.showFlow
  // The canvas has its own flow controls, and a flow's fills pause and stop with it.
  const jobShown = active && !flowing
  // An empty canvas can still be asked for its first step, and settings need no target.
  const blocked =
    active || flowing || (mode !== "workflow" && !targetCount && !looksLikeSettings(prompt.trim()))
  // The strip is for what needs a decision or a word: a failure, a result, changes, a preview, an undo, a notice.
  const finished = !active && job.status !== "idle"
  const error = job.status === "error"
  const strip =
    error ||
    finished ||
    pendingCount > 0 ||
    canUndo ||
    props.canUndoCanvas ||
    notice !== "" ||
    props.preview !== ""
  const undoHint = (
    <kbd aria-hidden="true" className="font-sans font-normal text-muted">
      {undoShortcut}
    </kbd>
  )

  const targetText =
    mode === "fill"
      ? targetCount
        ? `${cells(targetCount)} selected`
        : "Select cells to fill"
      : mode === "workflow"
        ? selectedCount
          ? `${count(selectedCount, "step")} selected`
          : count(targetCount, "step")
        : selectedCount
          ? `${count(selectedCount, "block")} selected`
          : `All ${count(targetCount, "block")}`
  // While a flow or job runs here, its progress takes the place of the count.
  const liveText = flowShown
    ? `Flow ${props.flow.status}, ${props.flow.done} / ${props.flow.total} steps`
    : active
      ? job.status === "thinking"
        ? "Waiting for the agent…"
        : job.total > 0
          ? `${job.filled} / ${job.total} ${progress(job)}`
          : ""
      : ""

  /** For a button that goes away once pressed, which would drop the focus with it. */
  const focusPrompt = () => bar.current?.querySelector<HTMLElement>("input, textarea")?.focus()

  /** Same, for a button that may stay: the prompt gets the focus only if the button is gone. */
  const act = (action: () => void) => () => {
    action()
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) focusPrompt()
    })
  }

  const chipOn = (on: boolean, onClass: string) => (on ? onClass : chipOff)

  // Enter sends from the chat's textarea; Shift+Enter is a new line; IME composition is left alone.
  function send() {
    if (blocked || !prompt.trim()) return
    // Settings can't be undone, so their prompt keeps native undo.
    setDraft(prompt, !looksLikeSettings(prompt.trim()))
    focusPrompt()
    props.onRun(prompt.trim())
  }

  const running = flowShown || jobShown
  const runControls = flowShown ? (
    <>
      <Button
        type="button"
        className={button}
        onClick={props.flow.status === "paused" ? props.onResumeFlow : props.onPauseFlow}
      >
        {props.flow.status === "paused" ? <PlayIcon size={14} weight="fill" /> : <PauseIcon size={14} weight="fill" />}
        {props.flow.status === "paused" ? "Resume" : "Pause"}
      </Button>
      <Button type="button" className={button} onClick={() => {
        focusPrompt()
        props.onStopFlow()
      }}>
        <StopIcon size={14} weight="fill" />
        Stop
      </Button>
    </>
  ) : (
    <>
      <Button type="button" className={button} onClick={job.status === "paused" ? props.onResume : props.onPause}>
        {job.status === "paused" ? <PlayIcon size={14} weight="fill" /> : <PauseIcon size={14} weight="fill" />}
        {job.status === "paused" ? "Resume" : "Pause"}
      </Button>
      <Button type="button" className={button} onClick={() => {
        focusPrompt()
        props.onStop()
      }}>
        <StopIcon size={14} weight="fill" />
        Stop
      </Button>
    </>
  )
  const settingChips = (
    <>
      <Button
        type="button"
        aria-expanded={props.settingsOpen}
        aria-label={`Model: ${props.modelLabel}, open settings`}
        data-changed={changed.has("model") ? "" : undefined}
        className={`${chip} ${chipOff} agent-chip`}
        onClick={(event) => props.onOpenSettings(event.currentTarget)}
      >
        <CpuIcon size={14} />
        {props.modelLabel}
      </Button>
      <Button
        type="button"
        aria-expanded={props.settingsOpen}
        aria-label={`Rows per batch: ${props.batchSize}, open settings`}
        data-changed={changed.has("batchSize") ? "" : undefined}
        className={`${chip} ${chipOff} agent-chip`}
        onClick={(event) => props.onOpenSettings(event.currentTarget)}
      >
        <RowsIcon size={14} />
        {count(props.batchSize, "row")}
      </Button>
      <Button
        type="button"
        aria-pressed={props.autoApprove}
        aria-label="Auto-approve low-risk changes"
        data-changed={changed.has("autoApprove") ? "" : undefined}
        className={`${chip} agent-chip ${chipOn(props.autoApprove, "border-accent bg-accent-soft text-ink")}`}
        onClick={props.onToggleAutoApprove}
      >
        <ShieldCheckIcon size={14} />
        {`Auto-approve ${props.autoApprove ? "on" : "off"}`}
      </Button>
      <Button
        type="button"
        aria-pressed={props.dryRun}
        aria-label="Dry run"
        data-changed={changed.has("dryRun") ? "" : undefined}
        className={`${chip} agent-chip ${chipOn(props.dryRun, "border-dashed border-[#8a5a00] bg-agent text-ink")}`}
        onClick={props.onToggleDryRun}
      >
        <FlaskIcon size={14} />
        {`Dry run ${props.dryRun ? "on" : "off"}`}
      </Button>
    </>
  )

  const stripNode = strip && (
    <div
      className={`flex min-h-10 flex-wrap items-center justify-between gap-x-3 gap-y-1.5 px-3 py-1.5 ${
        chat ? "rounded-md border border-line" : "border-t border-line"
      } ${
        error ? "bg-red-50" : props.preview ? "bg-agent" : pendingCount > 0 ? "bg-[#f2eeff]" : "bg-surface"
      }`}
    >
      <div className={`flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 ${chat ? "basis-full" : "flex-1"}`}>
        {error &&
          (props.canRetry ? (
            <p className="min-w-0 text-red-700">{job.error}</p>
          ) : (
            // A failure that can be retried is announced by its toast, so this text is no alert.
            <p role={job.retryable ? undefined : "alert"} className="min-w-0 text-red-700">
              {job.error}
            </p>
          ))}
        {finished && job.status !== "thinking" && job.total > 0 && (
          <span className="tabular-nums text-ink">
            {job.filled} / {job.total} {progress(job)}
          </span>
        )}
        {finished && job.note && <span className="text-ink">{job.note}</span>}
        {finished && props.approved && <span className="text-ink">{props.approved}</span>}
        {finished && job.missing > 0 && <span>{job.missing} got no value</span>}
        {finished && job.skipped > 0 && <span>{job.skipped} skipped (edited by you)</span>}
        {pendingCount > 0 && (
          <span className="font-medium tabular-nums">{count(pendingCount, "change")} to review</span>
        )}
        {props.preview && <span className="font-medium tabular-nums">{props.preview}</span>}
        {/* Announced by the live region above. */}
        <span aria-hidden="true" className="text-muted">
          {notice}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {error && props.canRetry && (
          <Button
            type="button"
            className={button}
            onClick={() => {
              focusPrompt()
              props.onRetry()
            }}
          >
            <ArrowClockwiseIcon size={14} />
            Retry
          </Button>
        )}
        {finished && (
          <Button
            type="button"
            className={`${button} ${chat ? "px-1.5!" : ""}`}
            // The drawer has no room for the word beside the other buttons.
            aria-label="Dismiss"
            title={chat ? "Dismiss" : undefined}
            onClick={act(props.onDismiss)}
          >
            <XIcon size={14} />
            {!chat && "Dismiss"}
          </Button>
        )}
        {props.preview && (
          <>
            <Button
              type="button"
              className={`${button} ${primary}`}
              disabled={active || flowing}
              onClick={act(props.onApply)}
            >
              <CheckIcon size={14} />
              Apply
            </Button>
            <Button
              type="button"
              className={button}
              aria-keyshortcuts={props.previewUndoNext ? "Meta+Z Control+Z" : undefined}
              onClick={act(props.onDiscard)}
            >
              <TrashIcon size={14} />
              Discard
              {props.previewUndoNext && undoHint}
            </Button>
          </>
        )}
        {props.canUndoCanvas && (
          <Button
            type="button"
            className={button}
            aria-keyshortcuts={props.canvasUndoNext ? "Meta+Z Control+Z" : undefined}
            onClick={act(props.onUndoCanvas)}
          >
            <ArrowCounterClockwiseIcon size={14} />
            Undo canvas change
            {props.canvasUndoNext && undoHint}
          </Button>
        )}
        {canUndo && (
          <Button
            type="button"
            className={button}
            aria-keyshortcuts={
              props.canvasUndoNext || props.previewUndoNext ? undefined : "Meta+Z Control+Z"
            }
            onClick={act(props.onUndo)}
          >
            <ArrowCounterClockwiseIcon size={14} />
            Undo last run
            {!props.canvasUndoNext && !props.previewUndoNext && undoHint}
          </Button>
        )}
        {pendingCount > 0 && (
          <Button
            type="button"
            className={props.preview ? button : `${button} ${primary}`}
            onClick={act(props.onApproveAll)}
          >
            <ChecksIcon size={14} />
            Approve all
          </Button>
        )}
      </div>
    </div>
  )

  const onSubmit = (event: FormEvent) => {
    event.preventDefault()
    send()
  }

  const runNow = (
    <Button type="submit" disabled={blocked || !prompt.trim()} className={`${runButton} ${primary}`}>
      <PlayIcon size={14} weight="fill" />
      Run
    </Button>
  )

  return (
    <>
      <div role="status" className="sr-only">
        {announcement(job, props.approved)}
      </div>
      <div role="status" className="sr-only">
        {notice}
      </div>
      <section ref={bar} aria-label="Agent" className={chat ? "flex flex-col gap-2" : "border-b border-line bg-surface"}>
        {chat ? (
          <>
            {stripNode}
            <form className="flex flex-col gap-2" onSubmit={onSubmit}>
              <textarea
                aria-label="Instruction for the agent"
                placeholder={placeholders[mode]}
                rows={3}
                value={prompt}
                onChange={(event) => setDraft(event.target.value, false)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return
                  event.preventDefault()
                  send()
                }}
                data-undo-run={submitted ? "" : undefined}
                className="field-sizing-content max-h-[8lh] min-h-[3lh] w-full resize-none rounded-md border border-line bg-surface px-2 py-1.5 placeholder:text-muted"
              />
              {!running && <div className="flex flex-wrap gap-1.5">{settingChips}</div>}
              <div className="flex items-center justify-between gap-2">
                <span className="min-w-0 text-muted tabular-nums">{liveText || targetText}</span>
                <div className="flex shrink-0 items-center gap-2">
                  {running ? (
                    runControls
                  ) : (
                    <Button
                      type="submit"
                      disabled={blocked || !prompt.trim()}
                      className={`${runButton} ${primary}`}
                    >
                      <PaperPlaneRightIcon size={14} weight="fill" />
                      Send
                    </Button>
                  )}
                </div>
              </div>
            </form>
          </>
        ) : (
          <>
            <form className="flex min-h-12 flex-wrap items-center gap-2 px-3 py-2" onSubmit={onSubmit}>
              <span className="shrink-0 whitespace-nowrap text-muted tabular-nums">{liveText || targetText}</span>
              <Input
                aria-label="Instruction for the agent"
                placeholder={placeholders[mode]}
                value={prompt}
                onValueChange={(next) => setDraft(next, false)}
                data-undo-run={submitted ? "" : undefined}
                className="h-8 min-w-40 flex-1 rounded-md border border-line px-2 placeholder:text-muted"
              />
              {running ? (
                runControls
              ) : (
                <>
                  {settingChips}
                  {runNow}
                </>
              )}
            </form>
            {stripNode}
          </>
        )}
      </section>
    </>
  )
}
