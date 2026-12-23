import type { FlowRun, FlowStep, Workflow, WorkflowNode } from "../types/workflow"
import type { CellChange, CellRef, OpsColumn, OpsRow, Sheet } from "../types/workspace"
import { findColumn, matches, runOrder } from "./workflow"

export const idleFlow: FlowRun = { status: "idle", done: 0, total: 0, steps: {} }

export const isFlowActive = (run: FlowRun) => run.status === "running" || run.status === "paused"

export interface FlowFill {
  prompt: string
  rows: OpsRow[]
  columns: OpsColumn[]
  targets: CellRef[]
  runId: string
  dryRun?: boolean
}

export interface FlowFillResult {
  status: "done" | "error" | "stopped"
  filled: number
  error?: string
}

export interface FlowRunnerOptions {
  /** Must reflect a write or a new column as soon as it is made. A dry run sees its preview. */
  getSheet(dryRun?: boolean): Sheet
  addColumns(columns: OpsColumn[]): void
  /** Takes a dry run's new columns and writes instead. */
  preview?: {
    addColumns(columns: OpsColumn[]): void
    write(change: CellChange): void
  }
  /** Writes one cell and records it for undo. */
  write(change: CellChange): void
  /** Settles when the fill job ends. */
  fill(request: FlowFill): Promise<FlowFillResult>
  pauseFill(): void
  resumeFill(): void
  stopFill(): void
  download(sheet: Sheet): void
  onChange(run: FlowRun): void
  /** The shortest time a step stays active, so progress can be followed. */
  stepMs?: number
}

interface Session {
  id: string
  dry: boolean
  paused: boolean
  stopped: boolean
  filling: boolean
  /** Cells the user edited since the flow started; theirs from then on. */
  edited: Set<string>
  wake?: () => void
}

interface StepResult {
  rows: OpsRow[]
  detail?: string
}

const noTrigger = "Add a trigger to start the flow."
const cellKey = (cell: CellRef) => JSON.stringify([cell.rowId, cell.columnKey])
const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`
const message = (error: unknown) => (error instanceof Error ? error.message : String(error))
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** A column with a key no other column has. */
function newColumn(columns: OpsColumn[], label: string, type: "text" | "boolean"): OpsColumn {
  const base = label.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "column"
  const taken = new Set(columns.map((column) => column.key))
  let key = base
  for (let n = 2; taken.has(key); n++) key = `${base}-${n}`
  return { key, label, type, width: type === "boolean" ? 96 : 200 }
}

let runs = 0

export function createFlowRunner(options: FlowRunnerOptions) {
  const { onChange, stepMs = 700 } = options
  let state = idleFlow
  let session: Session | null = null

  function set(patch: Partial<FlowRun>) {
    state = { ...state, ...patch }
    onChange(state)
  }

  const setStep = (id: string, step: FlowStep) => set({ steps: { ...state.steps, [id]: step } })
  const sheetOf = ({ dry }: Session) => options.getSheet(dry)
  const addColumns = ({ dry }: Session, columns: OpsColumn[]) =>
    dry ? options.preview!.addColumns(columns) : options.addColumns(columns)
  const write = ({ dry }: Session, change: CellChange) =>
    dry ? options.preview!.write(change) : options.write(change)

  async function fill(current: Session, node: WorkflowNode, rows: OpsRow[]): Promise<string> {
    const added: OpsColumn[] = []
    let columns = sheetOf(current).columns
    const outputs = node.outputs?.filter((name) => name.trim())
    let wanted: OpsColumn[] | undefined
    if (outputs?.length) {
      wanted = outputs.map((name) => {
        const found = findColumn(columns, name)
        if (found) return found
        const column = newColumn(columns, name.trim(), "text")
        added.push(column)
        columns = [...columns, column]
        return column
      })
    }
    if (added.length) addColumns(current, added)
    const targets = rows.flatMap((row) =>
      (wanted ?? columns)
        .filter((column) => !row.cells[column.key])
        .map((column) => ({ rowId: row.id, columnKey: column.key }))
        .filter((cell) => !current.edited.has(cellKey(cell)))
    )
    if (!targets.length) return "Nothing empty to fill"
    current.filling = true
    const result = await options.fill({
      prompt: node.prompt?.trim() || node.label.trim() || "Fill the empty cells",
      rows: sheetOf(current).rows,
      columns,
      targets,
      runId: current.id,
      ...(current.dry && { dryRun: true }),
    })
    current.filling = false
    if (current.stopped) return ""
    if (result.status === "error") throw new Error(result.error ?? "The agent failed.")
    // Something other than the flow stopped the job.
    if (result.status === "stopped") {
      stop()
      return ""
    }
    if (result.filled < targets.length)
      return `${current.dry ? "Previewed" : "Filled"} ${result.filled} of ${count(targets.length, "cell")}`
    return `${current.dry ? "Previewed" : "Filled"} ${count(result.filled, "cell")}`
  }

  function flag(current: Session, rows: OpsRow[]): string {
    const { columns } = sheetOf(current)
    let column = columns.find((item) => item.type === "boolean" && /flag/i.test(item.label))
    if (!column) {
      column = newColumn(columns, "Flagged", "boolean")
      addColumns(current, [column])
    }
    let flagged = 0
    for (const row of rows) {
      const cell = { rowId: row.id, columnKey: column.key }
      const oldValue = row.cells[column.key] ?? ""
      if (oldValue === "true" || current.edited.has(cellKey(cell))) continue
      write(current, { runId: current.id, ...cell, oldValue, newValue: "true" })
      flagged++
    }
    return `Flagged ${count(flagged, "row")}`
  }

  function act(current: Session, node: WorkflowNode, rows: OpsRow[]): string | undefined {
    const sheet = sheetOf(current)
    if (node.operation === "flag") return flag(current, rows)
    if (node.operation === "export") {
      if (!rows.length) return "No rows to export"
      if (current.dry) return `Dry run: would download ${count(rows.length, "row")}`
      options.download({ name: `${sheet.name} - ${node.label}`, columns: sheet.columns, rows })
      return `Downloaded ${count(rows.length, "row")}`
    }
    if (node.operation === "slack") {
      // Simulated: nothing leaves the browser.
      const amount = sheet.columns.find((column) => column.type === "currency")
      const detail = `Simulated: ${count(rows.length, "row")}`
      if (!amount) return detail
      const total = rows.reduce((sum, row) => {
        const value = Number((row.cells[amount.key] ?? "").replace(/[$,\s]/g, ""))
        return Number.isFinite(value) ? sum + value : sum
      }, 0)
      return `${detail}, $${total.toLocaleString("en-US", { maximumFractionDigits: 2 })}`
    }
  }

  async function execute(current: Session, node: WorkflowNode, rows: OpsRow[]): Promise<StepResult> {
    if (node.kind === "trigger" || node.kind === "filter") {
      const { condition } = node
      if (condition && !sheetOf(current).columns.some((column) => column.key === condition.columnKey))
        throw new Error(`No column "${condition.columnKey}" in this sheet.`)
      return { rows: rows.filter((row) => matches(row, condition)) }
    }
    if (node.kind === "model")
      return { rows, detail: rows.length ? await fill(current, node, rows) : "No rows" }
    return { rows, detail: act(current, node, rows) }
  }

  async function walk(current: Session, workflow: Workflow, order: WorkflowNode[]) {
    const outputs = new Map<string, Set<string>>()
    const live = () => session === current && !current.stopped
    for (const node of order) {
      while (current.paused && live()) await new Promise<void>((wake) => (current.wake = wake))
      if (!live()) return

      const upstream = new Set(
        workflow.edges
          .filter((edge) => edge.to === node.id)
          .flatMap((edge) => [...(outputs.get(edge.from) ?? [])])
      )
      const all = sheetOf(current).rows
      const input = node.kind === "trigger" ? all : all.filter((row) => upstream.has(row.id))
      const rowsIn = input.length
      setStep(node.id, { status: "active", rowsIn })
      const started = Date.now()
      let result: StepResult
      try {
        result = await execute(current, node, input)
      } catch (error) {
        if (!live()) return
        const detail = message(error)
        session = null
        set({
          status: "error",
          error: detail,
          steps: { ...state.steps, [node.id]: { status: "error", rowsIn, detail } },
        })
        return
      }
      if (!live()) return
      const left = stepMs - (Date.now() - started)
      if (left > 0) await sleep(left)
      if (!live()) return

      outputs.set(node.id, new Set(result.rows.map((row) => row.id)))
      set({
        done: state.done + 1,
        steps: {
          ...state.steps,
          [node.id]: {
            status: "done",
            rowsIn,
            rowsOut: result.rows.length,
            detail: result.detail,
          },
        },
      })
    }
    session = null
    set({ status: "done" })
  }

  function stop() {
    const current = session
    if (!current) return
    current.stopped = true
    session = null
    if (current.filling) options.stopFill()
    current.wake?.()
    const steps = Object.fromEntries(
      Object.entries(state.steps).map(([id, step]) => [
        id,
        step.status === "active" ? { status: "waiting" as const } : step,
      ])
    )
    set({ status: "idle", steps })
  }

  return {
    /**
     * Runs a snapshot of the workflow. Returns false while a flow is already running.
     * `runId` records the writes with an earlier run's, so they undo as one.
     */
    start(workflow: Workflow, { runId, dryRun = false }: { runId?: string; dryRun?: boolean } = {}): boolean {
      if (session) return false
      const order = runOrder(workflow)
      if (!order.length) {
        state = idleFlow
        set({ status: "error", error: noTrigger })
        return true
      }
      const current: Session = {
        id: runId ?? `flow-${Date.now().toString(36)}-${++runs}`,
        dry: dryRun,
        paused: false,
        stopped: false,
        filling: false,
        edited: new Set(),
      }
      session = current
      state = idleFlow
      set({
        status: "running",
        total: order.length,
        steps: Object.fromEntries(order.map((node) => [node.id, { status: "waiting" as const }])),
      })
      void walk(current, workflow, order)
      return true
    },
    pause() {
      if (!session || session.paused) return
      session.paused = true
      if (session.filling) options.pauseFill()
      set({ status: "paused" })
    },
    resume() {
      if (!session?.paused) return
      session.paused = false
      if (session.filling) options.resumeFill()
      set({ status: "running" })
      session.wake?.()
    },
    stop,
    /** The running flow's history run id. */
    runId: () => session?.id ?? null,
    noteUserEdit(cell: CellRef) {
      session?.edited.add(cellKey(cell))
    },
  }
}
