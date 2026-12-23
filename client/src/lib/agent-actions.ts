import type {
  AgentSettings,
  AgentSettingsRequest,
  RunOptions,
  SettingsUpdate,
} from "../types/settings"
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
import { apiUrl, statusMessage, unreachableMessage } from "./api"
import {
  SCHEDULE_DATE,
  SCHEDULE_HOURS,
  fromTimelineUpdate,
  readValue,
  resolveSchedule,
  timelineColumns,
} from "./schedule"
import { parseSse } from "./sse"

/** The kinds that work on a tab's own content. */
export type ViewKind = "fill" | "timeline" | "workflow"
export type JobKind = ViewKind | "settings"

export interface RunnerJob extends AgentJob {
  kind: JobKind
  /** Why a finished job changed nothing. */
  note?: string
  /** Targets left alone because the user edited them during the job. */
  skipped: number
  /** Targets the agent finished without giving a value. */
  missing: number
  /** The id a fill or timeline job records its writes under. */
  runId?: string
  /** A dry run: its changes are only previewed. */
  dry?: boolean
  /** A failed job that may well work if sent again. */
  retryable?: boolean
  /** A failed fill's targets that were neither written nor edited by the user. */
  remaining?: CellRef[]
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

const unexpected = "The agent server sent an unexpected response."
const cutOff = "The agent's reply was cut off."
const noMatch = "No blocks matched that instruction."
const noChange = "Nothing on the canvas changed"

const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Why a request failed, and whether sending it again could help. */
class RequestError extends Error {
  constructor(
    text: string,
    readonly retryable = true
  ) {
    super(text)
  }
}

const retryable = (error: unknown) => error instanceof RequestError && error.retryable

function runOptions({ model, batchSize }: RunOptions): RunOptions {
  return { ...(model && { model }), ...(batchSize && { batchSize }) }
}

async function post(
  path: string,
  body: AgentFillRequest | AgentTimelineRequest | AgentWorkflowRequest | AgentSettingsRequest,
  signal: AbortSignal
) {
  let response: Response
  try {
    response = await fetch(apiUrl(path), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal,
    })
  } catch {
    throw new RequestError(unreachableMessage())
  }
  if (response.ok) return response
  const { status } = response
  const data: unknown = await response.json().catch(() => undefined)
  const error = (data as { error?: unknown } | undefined)?.error
  let text = typeof error === "string" && error ? error : statusMessage(status)
  const wait = status === 429 ? Number(response.headers.get("retry-after")) : 0
  // The server's own message may already say how long.
  if (wait > 0 && !/\d+ seconds?\b/.test(text)) {
    const seconds = Math.ceil(wait)
    text = `${text.replace(/\.?$/, ".")} Try again in ${seconds} ${seconds === 1 ? "second" : "seconds"}.`
  }
  throw new RequestError(text, status >= 500 || status === 408 || status === 429)
}

const settingsFields = {
  model: "string",
  batchSize: "number",
  autoApprove: "boolean",
  dryRun: "boolean",
} as const

/** The fields of a reply that are settings, one update each; undefined when it isn't a reply. */
function settingsUpdates(data: unknown): SettingsUpdate[] | undefined {
  if (!isObject(data)) return
  const updates: SettingsUpdate[] = []
  for (const [key, value] of Object.entries(data)) {
    if (!(key in settingsFields)) continue
    if (typeof value !== settingsFields[key as keyof AgentSettings]) return
    updates.push({ [key]: value })
  }
  return updates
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
  /** Takes a dry run's writes, which touch neither the grid nor the history. */
  preview?(update: CellUpdate): void
  /** Changes one setting; false when it couldn't. */
  applySettings?(update: SettingsUpdate): boolean
  /** Between settings, so each one can be seen. */
  settingDelayMs?: number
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
  model?: string
  batchSize?: number
  /** `rows` and `columns` are then the sheet as previewed. */
  dryRun?: boolean
}

export interface TimelineStart {
  prompt: string
  rows: Sheet["rows"]
  columns: Sheet["columns"]
  today: string
  targetRowIds: string[]
  model?: string
  batchSize?: number
  dryRun?: boolean
}

export type WorkflowStart = AgentWorkflowRequest & RunOptions

interface Run {
  id: string
  /** Carries on after a pause. */
  advance(): void
  /** Canvas or settings changes still to make; each says whether it changed anything. */
  changes: (() => boolean)[]
  /** Between those changes. */
  gap: number
  dry: boolean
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
  const { settingDelayMs = 450 } = options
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

  function fail(current: Run, error: string, again: boolean) {
    end({
      status: "error",
      error,
      retryable: again,
      remaining: [...current.pending].map((key) => {
        const [rowId, columnKey] = JSON.parse(key) as [string, string]
        return { rowId, columnKey }
      }),
    })
  }

  function write({ id: runId, dry }: Run, update: CellUpdate) {
    if (dry) {
      if (!options.preview) throw new Error("The preview isn't available.")
      return options.preview(update)
    }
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
      if (outcome.error) return fail(current, outcome.error, true)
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
      write(current, update)
    } catch (error) {
      return fail(current, message(error), false)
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

  async function load(current: Run, args: AgentStart) {
    const { prompt, rows, columns, targets } = args
    const rowIds = [...new Set(targets.map((cell) => cell.rowId))]
    const wanted = new Set(rowIds)
    const columnKeys = [...new Set(targets.map((cell) => cell.columnKey))]
    let body: ReadableStream<Uint8Array>
    try {
      const response = await post(
        "/api/agent-fill",
        {
          ...runOptions(args),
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
        throw new RequestError(unexpected)
      body = response.body
    } catch (error) {
      if (run !== current) return
      fail(current, message(error), retryable(error))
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
  async function loadTimeline(current: Run, args: TimelineStart) {
    const { prompt, rows, columns, today, targetRowIds } = args
    const wanted = new Set(targetRowIds)
    const sent = rows
      .map((row, index) => ({ ...row, ...resolveSchedule(row, index, today) }))
      .filter((row) => wanted.has(row.id))
    let data: unknown
    try {
      const response = await post(
        "/api/agent-timeline",
        {
          ...runOptions(args),
          prompt,
          today,
          rows: sent,
          targetRowIds,
          columns: columns.map(({ key, label, type }) => ({ key, label, type })),
        },
        current.abort.signal
      )
      data = await response.json().catch(() => undefined)
      if (!Array.isArray(data) || !data.every(isTimelineUpdate)) throw new RequestError(unexpected)
    } catch (error) {
      if (run === current) fail(current, message(error), retryable(error))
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

  /** Makes a reply's canvas or settings changes one at a time. */
  function step(current: Run) {
    if (run !== current || current.paused || current.timer !== undefined) return
    const change = current.changes.shift()
    if (!change) {
      const nothing = job.kind === "settings" ? "No settings changed" : noChange
      return end({ status: "done", note: job.filled ? undefined : nothing })
    }
    let changed: boolean
    try {
      changed = change()
    } catch (error) {
      return end({ status: "error", error: message(error) })
    }
    // The callback may have stopped the job.
    if (run !== current) return
    set(changed ? { filled: job.filled + 1 } : { total: job.total - 1 })
    if (!current.changes.length) return step(current)
    current.timer = setTimeout(() => {
      current.timer = undefined
      step(current)
    }, current.gap)
  }

  /** The whole reply arrives at once; `read` turns it into changes, or undefined if it is malformed. */
  async function loadChanges(
    current: Run,
    path: string,
    body: AgentWorkflowRequest | AgentSettingsRequest,
    read: (data: unknown) => (() => boolean)[] | undefined
  ) {
    let changes: (() => boolean)[] | undefined
    try {
      const response = await post(path, body, current.abort.signal)
      changes = read(await response.json().catch(() => undefined))
      if (!changes) throw new RequestError(unexpected)
    } catch (error) {
      if (run === current) fail(current, message(error), retryable(error))
      return
    }
    if (run !== current) return
    current.changes = changes
    current.received.add("reply")
    set({ status: current.paused ? "paused" : "running", total: changes.length })
    step(current)
  }

  const canvasChanges = (data: unknown) =>
    Array.isArray(data) && data.every(isMutation)
      ? data.map((mutation) => () => {
          if (!options.applyMutation) throw new Error("The canvas isn't available.")
          return options.applyMutation(mutation)
        })
      : undefined

  const settingChanges = (data: unknown) =>
    settingsUpdates(data)?.map((update) => () => {
      if (!options.applySettings) throw new Error("The settings aren't available.")
      return options.applySettings(update)
    })

  function begin(kind: JobKind, keys: string[], { id, dry = false }: { id?: string; dry?: boolean } = {}) {
    const pending = new Set(keys)
    const stepped = kind === "workflow" || kind === "settings"
    const current: Run = {
      id: id ?? `run-${Date.now().toString(36)}-${++runs}`,
      advance: () => (stepped ? step(current) : pump(current)),
      changes: [],
      gap: kind === "settings" ? settingDelayMs : mutationDelayMs,
      dry,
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
    set({
      kind,
      status: "thinking",
      total: pending.size,
      ...(!stepped && { runId: current.id }),
      ...(dry && { dry }),
    })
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
      const current = begin("fill", args.targets.map(cellKey), { id: args.runId, dry: args.dryRun })
      current.types = new Map(args.columns.map((column) => [column.key, column.type]))
      void load(current, args)
      return true
    },
    startTimeline(args: TimelineStart): boolean {
      if (run || !args.targetRowIds.length || !args.prompt.trim()) return false
      void loadTimeline(begin("timeline", [], { dry: args.dryRun }), args)
      return true
    },
    startWorkflow(request: WorkflowStart): boolean {
      // Before the reply there is nothing to apply, so a pause has nothing to step through.
      if (run || !request.prompt.trim()) return false
      void loadChanges(begin("workflow", []), "/api/agent-workflow", request, canvasChanges)
      return true
    },
    startSettings(request: AgentSettingsRequest): boolean {
      if (run || !request.prompt.trim()) return false
      const current = begin("settings", [])
      void loadChanges(current, "/api/agent-settings", request, settingChanges)
      return true
    },
    /** Resolves with the job as it ended, stopped ones too; at once when none is active. */
    finished(): Promise<RunnerJob> {
      return run ? new Promise((resolve) => waiting.push(resolve)) : Promise.resolve(job)
    },
    /** The run id of the active job that writes cells. */
    runId: () => (run && (job.kind === "fill" || job.kind === "timeline") ? run.id : null),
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
