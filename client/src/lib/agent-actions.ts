import type { AgentWorkflowRequest, WorkflowMutation } from "../types/workflow"
import type {
  AgentFillRequest,
  AgentJob,
  AgentTimelineRequest,
  CellChange,
  CellRef,
  CellUpdate,
  ColumnType,
  GridSelection,
  OpsGridHandle,
  Sheet,
  TimelineUpdate,
} from "../types/workspace"
import {
  SCHEDULE_DATE,
  SCHEDULE_HOURS,
  fromTimelineUpdate,
  readValue,
  resolveSchedule,
  timelineColumns,
} from "./schedule"
import { parseSse } from "./sse"

export type JobKind = "fill" | "timeline" | "workflow"

export interface RunnerJob extends AgentJob {
  kind: JobKind
  /** Why a finished job changed nothing. */
  note?: string
  /** Targets left alone because the user edited them during the job. */
  skipped: number
  /** Targets the agent finished without giving a value. */
  missing: number
}

export const idleJob: RunnerJob = {
  kind: "fill",
  status: "idle",
  filled: 0,
  total: 0,
  skipped: 0,
  missing: 0,
}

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
const noMatch = "No blocks matched that instruction."
const noChange = "Nothing on the canvas changed"

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

async function post(
  url: string,
  body: AgentFillRequest | AgentTimelineRequest | AgentWorkflowRequest,
  signal: AbortSignal
) {
  let response: Response
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    })
  } catch {
    throw new Error(unreachable)
  }
  if (response.ok) return response
  const data: unknown = await response.json().catch(() => undefined)
  const error = (data as { error?: unknown } | undefined)?.error
  if (typeof error === "string" && error) throw new Error(error)
  // The dev proxy answers with a bare 5xx when nothing is listening behind it.
  throw new Error(`Agent server error (${response.status}). Check that it's running on port 8787.`)
}

function isTimelineUpdate(value: unknown): value is TimelineUpdate {
  if (!value || typeof value !== "object") return false
  const { rowId, scheduledDate, durationHours, category } = value as Record<string, unknown>
  return (
    typeof rowId === "string" &&
    (scheduledDate === undefined || typeof scheduledDate === "string") &&
    (durationHours === undefined || Number.isFinite(durationHours)) &&
    (category === undefined || typeof category === "string")
  )
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value)
const optionalString = (value: unknown) => value === undefined || typeof value === "string"

/** The text fields a node or a patch may carry, as the canvas expects them. */
function isNodeFields({ label, prompt, outputs, operation, condition }: Record<string, unknown>) {
  return (
    optionalString(label) &&
    optionalString(prompt) &&
    (outputs === undefined ||
      (Array.isArray(outputs) && outputs.every((item) => typeof item === "string"))) &&
    (operation === undefined || ["flag", "export", "slack"].includes(operation as string)) &&
    (condition === undefined ||
      (isObject(condition) &&
        typeof condition.columnKey === "string" &&
        typeof condition.op === "string" &&
        typeof condition.value === "string"))
  )
}

function isMutation(value: unknown): value is WorkflowMutation {
  if (!isObject(value)) return false
  const { action, node, patch, nodeId, from, to, before, after } = value
  if (action === "add_node")
    return (
      isObject(node) &&
      ["trigger", "filter", "model", "action"].includes(node.kind as string) &&
      typeof node.label === "string" &&
      isNodeFields(node) &&
      optionalString(before) &&
      optionalString(after)
    )
  if (action === "remove_node") return typeof nodeId === "string"
  if (action === "update_node")
    return typeof nodeId === "string" && isObject(patch) && isNodeFields(patch)
  return (
    (action === "connect" || action === "disconnect") &&
    typeof from === "string" &&
    typeof to === "string"
  )
}

export interface AgentRunnerOptions {
  getGrid(): OpsGridHandle | null
  /** Must reflect a write as soon as it is applied, not after the next render. */
  getRows(): Sheet["rows"]
  /** Writes a schedule key; cells go through the grid. */
  applySchedule?(update: CellUpdate): void
  /** One call per value the agent actually changed. */
  onApply?(change: CellChange): void
  onChange(job: RunnerJob): void
  delayMs?: number
  /** Applies one mutation to the latest workflow; false when it changed nothing. */
  applyMutation?(mutation: WorkflowMutation): boolean
  /** Between canvas changes, so each one can be seen. */
  mutationDelayMs?: number
}

export interface AgentStart {
  prompt: string
  rows: Sheet["rows"]
  columns: Sheet["columns"]
  targets: CellRef[]
  /** Records the writes under this id, so several jobs can undo as one. */
  runId?: string
}

export interface TimelineStart {
  prompt: string
  rows: Sheet["rows"]
  columns: Sheet["columns"]
  today: string
  targetRowIds: string[]
}

export type WorkflowStart = AgentWorkflowRequest

interface Run {
  id: string
  /** Carries on after a pause. */
  advance(): void
  mutations: WorkflowMutation[]
  /** Keys the user edited since the job started. */
  edited: Set<string>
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

let runs = 0

export function createAgentRunner(options: AgentRunnerOptions) {
  const { getGrid, getRows, onChange, delayMs = 180, mutationDelayMs = 400 } = options
  let waiting: ((job: RunnerJob) => void)[] = []
  let job = idleJob
  let run: Run | null = null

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
    const done = waiting
    waiting = []
    for (const resolve of done) resolve(job)
  }

  function write(runId: string, update: CellUpdate) {
    const { rowId, columnKey } = update
    const read = () => {
      const row = getRows().find((item) => item.id === rowId)
      return row ? readValue(row, columnKey) : ""
    }
    const oldValue = read()
    if (columnKey === SCHEDULE_DATE || columnKey === SCHEDULE_HOURS) {
      if (!options.applySchedule) throw new Error("The timeline isn't available.")
      options.applySchedule(update)
    } else {
      const grid = getGrid()
      if (!grid) throw new Error("The grid isn't available.")
      grid.applyUpdate(update)
    }
    const newValue = read()
    if (oldValue !== newValue) options.onApply?.({ runId, rowId, columnKey, oldValue, newValue })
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
      write(current.id, update)
    } catch (error) {
      return end({ status: "error", error: message(error) })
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
      const response = await post(
        "/api/agent-fill",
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
      if (!response.body || !response.headers.get("content-type")?.startsWith("text/event-stream"))
        throw new Error(unexpected)
      body = response.body
    } catch (error) {
      if (run !== current) return
      end({ status: "error", error: message(error) })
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

  /** The timeline's source answers all at once, so the total is known only then. */
  async function loadTimeline(current: Run, { prompt, rows, columns, today, targetRowIds }: TimelineStart) {
    const wanted = new Set(targetRowIds)
    const sent = rows
      .map((row, index) => ({ ...row, ...resolveSchedule(row, index, today) }))
      .filter((row) => wanted.has(row.id))
    let data: unknown
    try {
      const response = await post(
        "/api/agent-timeline",
        {
          prompt,
          today,
          rows: sent,
          targetRowIds,
          columns: columns.map(({ key, label, type }) => ({ key, label, type })),
        },
        current.abort.signal
      )
      data = await response.json().catch(() => undefined)
      if (!Array.isArray(data) || !data.every(isTimelineUpdate)) throw new Error(unexpected)
    } catch (error) {
      if (run === current) end({ status: "error", error: message(error) })
      return
    }
    if (run !== current) return

    const lane = timelineColumns(columns).lane?.key
    const byId = new Map(sent.map((row) => [row.id, row]))
    const changes = new Map<string, CellUpdate>()
    for (const update of data as TimelineUpdate[]) {
      const row = byId.get(update.rowId)
      if (!row) continue
      for (const change of fromTimelineUpdate(update, lane)) {
        const key = cellKey(change)
        if (change.value === readValue(row, change.columnKey)) changes.delete(key)
        else changes.set(key, change)
      }
    }
    let skipped = 0
    for (const [key, change] of changes) {
      if (current.edited.has(key)) skipped++
      else {
        current.pending.add(key)
        current.received.add(key)
        current.queue.push(change)
      }
    }
    current.peak = current.queue.length
    current.outcome = {}
    set({
      status: current.paused ? "paused" : "running",
      total: current.queue.length,
      skipped,
      note: changes.size ? undefined : noMatch,
    })
    pump(current)
  }

  /** Applies the reply's mutations one at a time. */
  function step(current: Run) {
    if (run !== current || current.paused || current.timer !== undefined) return
    const mutation = current.mutations.shift()
    if (!mutation) return end({ status: "done", note: job.filled ? undefined : noChange })
    let changed: boolean
    try {
      if (!options.applyMutation) throw new Error("The canvas isn't available.")
      changed = options.applyMutation(mutation)
    } catch (error) {
      return end({ status: "error", error: message(error) })
    }
    // The callback may have stopped the job.
    if (run !== current) return
    set(changed ? { filled: job.filled + 1 } : { total: job.total - 1 })
    if (!current.mutations.length) return step(current)
    current.timer = setTimeout(() => {
      current.timer = undefined
      step(current)
    }, mutationDelayMs)
  }

  async function loadWorkflow(current: Run, request: WorkflowStart) {
    let data: unknown
    try {
      const response = await post("/api/agent-workflow", request, current.abort.signal)
      data = await response.json().catch(() => undefined)
      if (!Array.isArray(data) || !data.every(isMutation)) throw new Error(unexpected)
    } catch (error) {
      if (run === current) end({ status: "error", error: message(error) })
      return
    }
    if (run !== current) return
    current.mutations = [...(data as WorkflowMutation[])]
    current.received.add("reply")
    set({ status: current.paused ? "paused" : "running", total: current.mutations.length })
    step(current)
  }

  function begin(kind: JobKind, keys: string[], id?: string) {
    const pending = new Set(keys)
    const current: Run = {
      id: id ?? `run-${Date.now().toString(36)}-${++runs}`,
      advance: () => (kind === "workflow" ? step(current) : pump(current)),
      mutations: [],
      edited: new Set(),
      abort: new AbortController(),
      pending,
      received: new Set(),
      types: new Map(),
      queue: [],
      paused: false,
      peak: 0,
      nextAt: 0,
    }
    run = current
    job = idleJob
    set({ kind, status: "thinking", total: pending.size })
    return current
  }

  function stop() {
    if (run) end({ status: "idle" })
  }

  /** Clears the job from the bar. */
  function dismiss() {
    stop()
    job = idleJob
    onChange(job)
  }

  return {
    /** Returns false when a job is already active or there is nothing to do. */
    start(args: AgentStart): boolean {
      if (run || !args.targets.length || !args.prompt.trim()) return false
      const current = begin("fill", args.targets.map(cellKey), args.runId)
      current.types = new Map(args.columns.map((column) => [column.key, column.type]))
      void load(current, args)
      return true
    },
    startTimeline(args: TimelineStart): boolean {
      if (run || !args.targetRowIds.length || !args.prompt.trim()) return false
      void loadTimeline(begin("timeline", []), args)
      return true
    },
    startWorkflow(request: WorkflowStart): boolean {
      // Before the reply there is nothing to apply, so a pause has nothing to step through.
      if (run || !request.prompt.trim()) return false
      void loadWorkflow(begin("workflow", []), request)
      return true
    },
    /** Resolves with the job as it ended, stopped ones too; at once when none is active. */
    finished(): Promise<RunnerJob> {
      return run ? new Promise((resolve) => waiting.push(resolve)) : Promise.resolve(job)
    },
    /** The run id of the active job that writes cells. */
    runId: () => (run && job.kind !== "workflow" ? run.id : null),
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
      run.advance()
    },
    stop,
    dismiss,
    noteUserEdit(cell: CellRef) {
      if (!run) return
      run.edited.add(cellKey(cell))
      if (run.pending.delete(cellKey(cell))) set({ total: job.total - 1, skipped: job.skipped + 1 })
    },
  }
}
