import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { FlowRun, Workflow, WorkflowNode } from "../types/workflow"
import type { CellChange, Sheet } from "../types/workspace"
import { createFlowRunner, type FlowFill, type FlowFillResult } from "./flow-runner"

const base: Sheet = {
  name: "Invoices",
  columns: [
    { key: "name", label: "Name", type: "text", width: 1 },
    { key: "amount", label: "Amount", type: "currency", width: 1 },
    { key: "note", label: "Note", type: "text", width: 1 },
  ],
  rows: [
    { id: "1", cells: { name: "Acme", amount: "30000", note: "" } },
    { id: "2", cells: { name: "Bolt", amount: "100", note: "kept" } },
    { id: "3", cells: { name: "Cog", amount: "1265", note: "" } },
  ],
}

const node = (id: string, kind: WorkflowNode["kind"], more: Partial<WorkflowNode> = {}): WorkflowNode => ({
  id,
  kind,
  label: id,
  x: 0,
  y: 0,
  ...more,
})

/** The nodes in a line, unless edges say otherwise. */
const flowOf = (nodes: WorkflowNode[], edges?: [string, string][]): Workflow => ({
  nodes: nodes.map((item, i) => ({ ...item, x: i })),
  edges: (edges ?? nodes.slice(1).map((item, i) => [nodes[i]!.id, item.id])).map(([from, to]) => ({
    from: from!,
    to: to!,
  })),
})

const over = (value: string) => ({ columnKey: "amount", op: "gt" as const, value })

function setup(stepMs = 10) {
  let sheet = base
  let run!: FlowRun
  const changes: CellChange[] = []
  const downloads: Sheet[] = []
  const fills: (FlowFill & { end(result?: Partial<FlowFillResult>): void })[] = []
  const controls = { pause: vi.fn(), resume: vi.fn(), stop: vi.fn() }
  const flow = createFlowRunner({
    stepMs,
    getSheet: () => sheet,
    addColumns: (columns) => (sheet = { ...sheet, columns: [...sheet.columns, ...columns] }),
    write: (change) => {
      changes.push(change)
      sheet = {
        ...sheet,
        rows: sheet.rows.map((row) =>
          row.id === change.rowId
            ? { ...row, cells: { ...row.cells, [change.columnKey]: change.newValue } }
            : row
        ),
      }
    },
    fill: (request) =>
      new Promise((resolve) =>
        fills.push({
          ...request,
          end: (result) => resolve({ status: "done", filled: request.targets.length, ...result }),
        })
      ),
    pauseFill: controls.pause,
    resumeFill: controls.resume,
    stopFill: controls.stop,
    download: (next) => downloads.push(next),
    onChange: (next) => (run = next),
  })
  return { flow, fills, changes, downloads, controls, run: () => run, sheet: () => sheet }
}

const tick = (ms = 100) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

describe("flow runner", () => {
  it("walks steps in order, giving each the union of what feeds it", async () => {
    const t = setup()
    t.flow.start(
      flowOf(
        [
          node("t", "trigger"),
          node("big", "filter", { condition: over("10000") }),
          node("small", "filter", { condition: { columnKey: "amount", op: "lt", value: "500" } }),
          node("out", "action", { operation: "export" }),
        ],
        [["t", "big"], ["t", "small"], ["big", "out"], ["small", "out"]]
      )
    )
    expect(t.run()).toMatchObject({ status: "running", done: 0, total: 4 })
    expect(t.run().steps.t!.status).toBe("active")
    expect(t.run().steps.out!.status).toBe("waiting")
    await tick()
    expect(t.run()).toMatchObject({ status: "done", done: 4 })
    expect(t.run().steps.big).toMatchObject({ rowsIn: 3, rowsOut: 1 })
    expect(t.run().steps.out).toMatchObject({ rowsIn: 2, detail: "Downloaded 2 rows" })
    expect(t.downloads[0]!.rows.map((row) => row.id)).toEqual(["1", "2"])
    expect(t.downloads[0]!.name).toBe("Invoices - out")
  })

  it("keeps each step active for the minimum time", async () => {
    const t = setup(700)
    t.flow.start(flowOf([node("t", "trigger"), node("a", "action", { operation: "slack" })]))
    await tick(699)
    expect(t.run().done).toBe(0)
    await tick(1)
    expect(t.run().done).toBe(1)
    await tick(700)
    expect(t.run().steps.a!.detail).toBe("Simulated: 3 rows, $31,365")
  })

  it("fills only empty output cells, adding missing columns, and waits for the fill", async () => {
    const t = setup()
    t.flow.start(
      flowOf([
        node("t", "trigger"),
        node("m", "model", { prompt: "Sort", outputs: ["note", "Next Step"] }),
        node("f", "action", { operation: "flag" }),
      ])
    )
    await tick()
    expect(t.run()).toMatchObject({ done: 1 })
    expect(t.sheet().columns.map((column) => column.label)).toContain("Next Step")
    const request = t.fills[0]!
    expect(request.prompt).toBe("Sort")
    expect(request.targets.map((cell) => `${cell.rowId}:${cell.columnKey}`)).toEqual([
      "1:note", "1:next-step", "2:next-step", "3:note", "3:next-step",
    ])
    request.end()
    await tick()
    expect(t.run().steps.m!.detail).toBe("Filled 5 cells")
    expect(t.run().steps.f!.detail).toBe("Flagged 3 rows")
    expect(t.sheet().columns.at(-1)).toMatchObject({ label: "Flagged", type: "boolean" })
    expect(new Set(t.changes.map((change) => change.runId))).toEqual(new Set([request.runId]))
  })

  it("doesn't flag twice, or over a user's edit", async () => {
    const t = setup()
    const flow = flowOf([
      node("t", "trigger"),
      node("a", "action", { operation: "flag" }),
      node("b", "action", { operation: "flag" }),
    ])
    t.flow.start(flow)
    t.flow.noteUserEdit({ rowId: "2", columnKey: "flagged" })
    await tick()
    expect(t.run().steps.a!.detail).toBe("Flagged 2 rows")
    expect(t.run().steps.b!.detail).toBe("Flagged 0 rows")
  })

  it("asks for nothing when there are no rows or nothing is empty", async () => {
    const t = setup()
    t.flow.start(
      flowOf([node("t", "trigger"), node("m", "model", { outputs: ["Name"] })])
    )
    await tick()
    expect(t.run().steps.m!.detail).toBe("Nothing empty to fill")
    t.flow.start(
      flowOf([
        node("t", "trigger", { condition: over("999999") }),
        node("m", "model"),
        node("e", "action", { operation: "export" }),
      ])
    )
    await tick()
    expect(t.run().steps.m!.detail).toBe("No rows")
    expect(t.run().steps.e!.detail).toBe("No rows to export")
    expect(t.fills).toHaveLength(0)
    expect(t.downloads).toHaveLength(0)
  })

  it("ends on a missing column or a failed fill, leaving later steps waiting", async () => {
    const t = setup()
    t.flow.start(
      flowOf([
        node("t", "trigger", { condition: { columnKey: "gone", op: "gt", value: "1" } }),
        node("m", "model"),
      ])
    )
    await tick()
    expect(t.run()).toMatchObject({ status: "error", error: 'No column "gone" in this sheet.' })
    expect(t.run().steps.m!.status).toBe("waiting")

    t.flow.start(flowOf([node("t", "trigger"), node("m", "model"), node("a", "action")]))
    await tick()
    t.fills[0]!.end({ status: "error", error: "No key" })
    await tick()
    expect(t.run()).toMatchObject({ status: "error", error: "No key", done: 1 })
    expect(t.run().steps.m).toMatchObject({ status: "error", detail: "No key" })
    expect(t.run().steps.a!.status).toBe("waiting")
    expect(t.flow.runId()).toBeNull()
  })

  it("holds before the next step while paused, pausing a fill in progress", async () => {
    const t = setup()
    t.flow.start(flowOf([node("t", "trigger"), node("m", "model"), node("a", "action")]))
    t.flow.pause()
    await tick()
    expect(t.run()).toMatchObject({ status: "paused", done: 1 })
    expect(t.fills).toHaveLength(0)
    t.flow.resume()
    await tick()
    t.flow.pause()
    expect(t.controls.pause).toHaveBeenCalledTimes(1)
    t.flow.resume()
    expect(t.controls.resume).toHaveBeenCalledTimes(1)
    t.fills[0]!.end()
    await tick()
    expect(t.run()).toMatchObject({ status: "done", done: 3 })
  })

  it("stops, along with its fill, and nothing more happens", async () => {
    const t = setup()
    t.flow.start(flowOf([node("t", "trigger"), node("m", "model"), node("a", "action")]))
    await tick()
    t.flow.stop()
    expect(t.controls.stop).toHaveBeenCalled()
    expect(t.run()).toMatchObject({ status: "idle", done: 1 })
    expect(t.run().steps.m!.status).toBe("waiting")
    t.fills[0]!.end({ status: "stopped" })
    await tick()
    expect(t.run()).toMatchObject({ status: "idle", done: 1 })
  })

  it("needs a trigger", () => {
    const t = setup()
    t.flow.start(flowOf([node("a", "action")]))
    expect(t.run()).toMatchObject({ status: "error", error: "Add a trigger to start the flow." })
  })
})

describe("flow dry run", () => {
  it("sends new columns and writes to the preview, and downloads nothing", async () => {
    let sheet = base
    let run!: FlowRun
    const real = vi.fn()
    const previewed: CellChange[] = []
    const fills: FlowFill[] = []
    const flow = createFlowRunner({
      stepMs: 0,
      getSheet: (dryRun) => (dryRun ? sheet : base),
      addColumns: real,
      write: real,
      preview: {
        addColumns: (columns) => (sheet = { ...sheet, columns: [...sheet.columns, ...columns] }),
        write: (change) => previewed.push(change),
      },
      fill: async (request) => {
        fills.push(request)
        return { status: "done", filled: request.targets.length }
      },
      pauseFill: () => {},
      resumeFill: () => {},
      stopFill: () => {},
      download: real,
      onChange: (next) => (run = next),
    })
    flow.start(
      flowOf([
        node("t", "trigger"),
        node("m", "model", { outputs: ["Summary"] }),
        node("f", "action", { operation: "flag" }),
        node("e", "action", { operation: "export" }),
      ]),
      { dryRun: true }
    )
    await tick()
    expect(run.status).toBe("done")
    expect(real).not.toHaveBeenCalled()
    expect(fills[0]).toMatchObject({ dryRun: true })
    expect(previewed).toHaveLength(3)
    expect(run.steps.e!.detail).toBe("Dry run: would download 3 rows")
  })
})
