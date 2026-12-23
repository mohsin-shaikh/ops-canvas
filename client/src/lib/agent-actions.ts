import type {
  AgentFillRequest,
  AgentJob,
  CellChange,
  CellRef,
  CellUpdate,
  ColumnType,
  GridSelection,
  OpsGridHandle,
  Sheet,
} from "../types/workspace"
import { parseSse } from "./sse"

export interface RunnerJob extends AgentJob {
  /** Targets left alone because the user edited them during the job. */
  skipped: number
  /** Targets the agent finished without giving a value. */
  missing: number
}

export const idleJob: RunnerJob = { status: "idle", filled: 0, total: 0, skipped: 0, missing: 0 }

export function isJobActive(job: AgentJob) {
  return job.status === "thinking" || job.status === "running" || job.status === "paused"
}

const cellKey = (cell: CellRef) => JSON.stringify([cell.rowId, cell.columnKey])

export function emptyCells(sheet: Sheet, rowIds?: string[]): CellRef[] {
  const wanted = rowIds && new Set(rowIds)
  return sheet.rows
    .filter((row) => !wanted || wanted.has(row.id))
    .flatMap((row) =>
      sheet.columns
        .filter((column) => !row.cells[column.key])
        .map((column) => ({ rowId: row.id, columnKey: column.key }))
    )
}

/** Selected cells are the targets; a selection of rows alone targets their empty cells. */
export function selectionTargets(sheet: Sheet, selection: GridSelection): CellRef[] {
  if (selection.cells.length) return selection.cells
  return selection.rowIds.length ? emptyCells(sheet, selection.rowIds) : []
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** Fits an agent value to its column; undefined means it can't be used. */
function normalize(value: string, type: ColumnType): string | undefined {
  if (type === "boolean") {
    const word = value.trim().toLowerCase()
    if (["yes", "true", "1"].includes(word)) return "true"
    return ["no", "false", "0"].includes(word) ? "false" : undefined
  }
  if (type === "text") return value
  const plain = value.replace(/\$/g, "").replace(/(\d),(?=\d{3}(\D|$))/g, "$1").trim()
  return plain && Number.isFinite(Number(plain)) ? plain : value
}

const unreachable = "Can't reach the agent server. Check that it's running on port 8787."
const unexpected = "The agent server sent an unexpected response."
const cutOff = "The agent's reply was cut off."

async function requestStream(body: AgentFillRequest, signal: AbortSignal) {
  let response: Response
  try {
    response = await fetch("/api/agent-fill", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    })
  } catch {
    throw new Error(unreachable)
  }
  if (response.ok) {
    if (response.body && response.headers.get("content-type")?.startsWith("text/event-stream"))
      return response.body
    throw new Error(unexpected)
  }
  const data: unknown = await response.json().catch(() => undefined)
  const message = (data as { error?: unknown } | undefined)?.error
  if (typeof message === "string" && message) throw new Error(message)
  // The dev proxy answers with a bare 5xx when nothing is listening behind it.
  throw new Error(`Agent server error (${response.status}). Check that it's running on port 8787.`)
}

export interface AgentRunnerOptions {
  getGrid(): OpsGridHandle | null
  /** Must reflect a write as soon as it is applied, not after the next render. */
  getRows(): Sheet["rows"]
  onChange(job: RunnerJob): void
  delayMs?: number
}

export interface AgentStart {
  prompt: string
  rows: Sheet["rows"]
  columns: Sheet["columns"]
  targets: CellRef[]
}

interface Run {
  abort: AbortController
  /** Targets not yet filled or skipped. */
  pending: Set<string>
  received: Set<string>
  types: Map<string, ColumnType>
  queue: CellUpdate[]
  /** Set once the stream is over; queued cells are still applied first. */
  outcome?: { error?: string }
  paused: boolean
  /** Largest queue since it was last empty; sets the pace. */
  peak: number
  nextAt: number
  timer?: ReturnType<typeof setTimeout>
}

// A backlog is paced to clear in about this long, so the grid never trails far behind.
const maxBacklogMs = 5_000

export function createAgentRunner({ getGrid, getRows, onChange, delayMs = 180 }: AgentRunnerOptions) {
  let job = idleJob
  let run: Run | null = null
  let history: CellChange[] = []

  function set(patch: Partial<RunnerJob>) {
    job = { ...job, ...patch }
    onChange(job)
  }

  function end(patch: Partial<RunnerJob>) {
    if (run) {
      clearTimeout(run.timer)
      run.abort.abort()
    }
    run = null
    set(patch)
  }

  function write(update: CellUpdate) {
    const grid = getGrid()
    if (!grid) throw new Error("The grid isn't available.")
    const row = getRows().find((item) => item.id === update.rowId)
    const oldValue = row?.cells[update.columnKey] ?? ""
    grid.applyUpdate(update)
    const { rowId, columnKey, value } = update
    history.push({ rowId, columnKey, oldValue, newValue: value })
  }

  /** Applies the next queued cell when it is due, or ends a finished job. */
  function pump(current: Run) {
    if (run !== current) return
    const { queue, pending } = current
    while (queue[0] && !pending.has(cellKey(queue[0]))) queue.shift()
    if (!queue.length) {
      current.peak = 0
      const { outcome } = current
      if (!outcome) return
      if (outcome.error) return end({ status: "error", error: outcome.error })
      return end({ status: "done", missing: pending.size })
    }
    if (current.paused || current.timer !== undefined) return

    const later = (ms: number) => {
      current.timer = setTimeout(() => {
        current.timer = undefined
        pump(current)
      }, ms)
    }
    const wait = current.nextAt - Date.now()
    if (wait > 0) return later(wait)

    const delay = Math.min(delayMs, maxBacklogMs / current.peak)
    const update = queue.shift()!
    try {
      write(update)
    } catch (error) {
      return end({ status: "error", error: error instanceof Error ? error.message : String(error) })
    }
    pending.delete(cellKey(update))
    current.nextAt = Date.now() + delay
    set({ filled: job.filled + 1 })
    if (queue.length) later(delay)
    else pump(current)
  }

  function receive(current: Run, data: unknown) {
    const { rowId, columnKey, value } = (data ?? {}) as Partial<CellUpdate>
    if (typeof rowId !== "string" || typeof columnKey !== "string" || typeof value !== "string")
      return
    const key = cellKey({ rowId, columnKey })
    if (!current.pending.has(key) || current.received.has(key)) return
    const fitted = normalize(value, current.types.get(columnKey) ?? "text")
    if (fitted === undefined) return
    current.received.add(key)
    current.queue.push({ rowId, columnKey, value: fitted })
    current.peak = Math.max(current.peak, current.queue.length)
    if (job.status === "thinking") set({ status: "running" })
    pump(current)
  }

  async function load(current: Run, { prompt, rows, columns, targets }: AgentStart) {
    const rowIds = [...new Set(targets.map((cell) => cell.rowId))]
    const wanted = new Set(rowIds)
    const columnKeys = [...new Set(targets.map((cell) => cell.columnKey))]
    let body: ReadableStream<Uint8Array>
    try {
      body = await requestStream(
        {
          prompt,
          rows: rows.filter((row) => wanted.has(row.id)),
          targetRowIds: rowIds,
          targetColumnKeys: columnKeys,
          columns: columns
            .filter((column) => columnKeys.includes(column.key))
            .map(({ key, label, type }) => ({ key, label, type })),
        },
        current.abort.signal
      )
    } catch (error) {
      if (run !== current) return
      end({ status: "error", error: error instanceof Error ? error.message : String(error) })
      return
    }

    let outcome: Run["outcome"]
    try {
      for await (const { event, data } of parseSse(body)) {
        if (run !== current) return
        if (event === "cell-update") receive(current, parseJson(data))
        else if (event === "done") outcome = {}
        else if (event === "error") {
          const message = (parseJson(data) as { error?: unknown } | undefined)?.error
          outcome = { error: typeof message === "string" && message ? message : unexpected }
        }
        if (outcome) break
      }
    } catch {
      // A dropped connection is reported the same way as a stream that just ends.
    }
    if (run !== current) return
    current.outcome = outcome ?? { error: cutOff }
    pump(current)
  }

  function stop() {
    if (run) end({ status: "idle" })
  }

  /** Clears the job from the bar; its history stays. */
  function dismiss() {
    stop()
    job = idleJob
    onChange(job)
  }

  return {
    /** Returns false when a job is already active or there is nothing to do. */
    start({ prompt, rows, columns, targets }: AgentStart): boolean {
      if (run || !targets.length || !prompt.trim()) return false
      const pending = new Set(targets.map(cellKey))
      run = {
        abort: new AbortController(),
        pending,
        received: new Set(),
        types: new Map(columns.map((column) => [column.key, column.type])),
        queue: [],
        paused: false,
        peak: 0,
        nextAt: 0,
      }
      history = []
      job = idleJob
      set({ status: "thinking", total: pending.size, error: undefined })
      void load(run, { prompt, rows, columns, targets })
      return true
    },
    pause() {
      if (!run || run.paused) return
      run.paused = true
      clearTimeout(run.timer)
      run.timer = undefined
      set({ status: "paused" })
    },
    resume() {
      if (!run?.paused) return
      run.paused = false
      set({ status: run.received.size ? "running" : "thinking" })
      pump(run)
    },
    stop,
    dismiss,
    /** For a new sheet: also forgets the history. */
    reset() {
      history = []
      dismiss()
    },
    /** Agent writes of the most recent job, oldest first. */
    history(): readonly CellChange[] {
      return history
    },
    noteUserEdit(cell: CellRef) {
      if (run?.pending.delete(cellKey(cell))) set({ total: job.total - 1, skipped: job.skipped + 1 })
    },
  }
}
