import type {
  AgentFillRequest,
  AgentJob,
  CellRef,
  CellUpdate,
  GridSelection,
  OpsGridHandle,
  Sheet,
} from "../types/workspace"

export interface RunnerJob extends AgentJob {
  /** Targets left alone because the user edited them during the job. */
  skipped: number
}

export const idleJob: RunnerJob = { status: "idle", filled: 0, total: 0, skipped: 0 }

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

function parseUpdates(data: unknown, targets: CellRef[]): CellUpdate[] {
  if (!Array.isArray(data)) throw new Error("The agent server sent an unexpected response.")
  const allowed = new Set(targets.map(cellKey))
  const updates = new Map<string, CellUpdate>()
  for (const item of data as Partial<CellUpdate>[]) {
    const { rowId, columnKey, value } = item ?? {}
    if (typeof rowId !== "string" || typeof columnKey !== "string" || typeof value !== "string")
      continue
    const key = cellKey({ rowId, columnKey })
    if (allowed.has(key)) updates.set(key, { rowId, columnKey, value })
  }
  return [...updates.values()]
}

const unreachable = "Can't reach the agent server. Check that it's running on port 8787."

async function requestUpdates(body: AgentFillRequest, signal: AbortSignal): Promise<unknown> {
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
  const data: unknown = await response.json().catch(() => undefined)
  if (response.ok) return data
  const message = (data as { error?: unknown } | undefined)?.error
  if (typeof message === "string" && message) throw new Error(message)
  // The dev proxy answers with a bare 5xx when nothing is listening behind it.
  throw new Error(`Agent server error (${response.status}). Check that it's running on port 8787.`)
}

export interface AgentRunnerOptions {
  getGrid(): OpsGridHandle | null
  onChange(job: RunnerJob): void
  delayMs?: number
}

export interface AgentStart {
  prompt: string
  rows: Sheet["rows"]
  targets: CellRef[]
}

interface Run {
  abort: AbortController
  edited: Set<string>
  queue: CellUpdate[] | null
  paused: boolean
  delay: number
  timer?: ReturnType<typeof setTimeout>
}

// Large jobs speed up so the paced fill doesn't take minutes.
const maxFillMs = 20_000

export function createAgentRunner({ getGrid, onChange, delayMs = 180 }: AgentRunnerOptions) {
  let job = idleJob
  let run: Run | null = null

  function set(patch: Partial<RunnerJob>) {
    job = { ...job, ...patch }
    onChange(job)
  }

  function end(patch: Partial<RunnerJob>) {
    if (run) clearTimeout(run.timer)
    run = null
    set(patch)
  }

  function step(current: Run) {
    if (run !== current || current.paused || !current.queue) return
    let update = current.queue.shift()
    let skipped = 0
    while (update && current.edited.has(cellKey(update))) {
      skipped++
      update = current.queue.shift()
    }
    if (skipped) set({ total: job.total - skipped, skipped: job.skipped + skipped })
    if (!update) return end({ status: "done" })
    const grid = getGrid()
    if (!grid) return end({ status: "error", error: "The grid isn't available." })
    grid.applyUpdate(update)
    set({ filled: job.filled + 1 })
    if (!current.queue.length) return end({ status: "done" })
    current.timer = setTimeout(() => step(current), current.delay)
  }

  async function load(current: Run, { prompt, rows, targets }: AgentStart) {
    const rowIds = [...new Set(targets.map((cell) => cell.rowId))]
    const wanted = new Set(rowIds)
    try {
      const data = await requestUpdates(
        {
          prompt,
          rows: rows.filter((row) => wanted.has(row.id)),
          targetRowIds: rowIds,
          targetColumnKeys: [...new Set(targets.map((cell) => cell.columnKey))],
        },
        current.abort.signal
      )
      if (run !== current) return
      current.queue = parseUpdates(data, targets)
      current.delay = Math.min(delayMs, maxFillMs / Math.max(1, current.queue.length))
      set({ total: current.queue.length, status: current.paused ? "paused" : "running" })
      step(current)
    } catch (error) {
      if (run !== current) return
      end({ status: "error", error: error instanceof Error ? error.message : String(error) })
    }
  }

  function stop() {
    if (!run) return
    run.abort.abort()
    end({ status: "idle" })
  }

  return {
    /** Returns false when a job is already active or there is nothing to do. */
    start(input: AgentStart): boolean {
      if (run || !input.targets.length || !input.prompt.trim()) return false
      run = { abort: new AbortController(), edited: new Set(), queue: null, paused: false, delay: delayMs }
      job = idleJob
      set({ status: "thinking", error: undefined })
      void load(run, input)
      return true
    },
    pause() {
      if (!run || run.paused) return
      run.paused = true
      clearTimeout(run.timer)
      set({ status: "paused" })
    },
    resume() {
      if (!run?.paused) return
      run.paused = false
      set({ status: run.queue ? "running" : "thinking" })
      if (run.queue) {
        const current = run
        current.timer = setTimeout(() => step(current), current.delay)
      }
    },
    stop,
    reset() {
      stop()
      job = idleJob
      onChange(job)
    },
    noteUserEdit(cell: CellRef) {
      run?.edited.add(cellKey(cell))
    },
  }
}
