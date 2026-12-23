import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { CellChange, CellRef, CellUpdate, OpsGridHandle, Sheet } from "../types/workspace"
import { SCHEDULE_DATE, SCHEDULE_HOURS, applyUpdates } from "./schedule"
import { createAgentRunner, selectionTargets, type RunnerJob } from "./agent-actions"

const columns: Sheet["columns"] = [
  { key: "a", label: "A", type: "text", width: 1 },
  { key: "b", label: "B", type: "text", width: 1 },
]
const targets: CellRef[] = [
  { rowId: "1", columnKey: "a" },
  { rowId: "1", columnKey: "b" },
  { rowId: "2", columnKey: "a" },
]
const reply: CellUpdate[] = targets.map((cell, i) => ({ ...cell, value: `v${i}` }))

function fakeStream() {
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const cancel = vi.fn()
  const body = new ReadableStream<Uint8Array>({ start: (c) => void (controller = c), cancel })
  const raw = (text: string) => controller.enqueue(new TextEncoder().encode(text))
  const frame = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
  return {
    response: new Response(body, { headers: { "content-type": "text/event-stream" } }),
    cancel,
    cells: (...updates: unknown[]) => raw(updates.map((u) => frame("cell-update", u)).join("")),
    done: () => raw(frame("done", {})),
    error: (error: string) => raw(frame("error", { error })),
    close: () => controller.close(),
    fail: () => controller.error(new Error("socket")),
  }
}

function setup({ respond, sheet }: { respond?: () => Promise<Response>; sheet?: Partial<Sheet> } = {}) {
  const stream = fakeStream()
  const applied: CellUpdate[] = []
  let rows: Sheet["rows"] = sheet?.rows ?? [
    { id: "1", cells: { a: "old", b: "" } },
    { id: "2", cells: { a: "", b: "" } },
    { id: "3", cells: { a: "", b: "" } },
  ]
  let job!: RunnerJob
  const grid: OpsGridHandle = {
    applyUpdate: (update) => {
      applied.push(update)
      rows = rows.map((row) =>
        row.id === update.rowId
          ? { ...row, cells: { ...row.cells, [update.columnKey]: update.value } }
          : row
      )
    },
    select: () => {},
    clearSelection: () => {},
    focusCell: () => {},
  }
  const request = vi.fn(respond ?? (async () => stream.response))
  vi.stubGlobal("fetch", request)
  const changes: CellChange[] = []
  const runner = createAgentRunner({
    onApply: (change) => changes.push(change),
    applySchedule: (update) => {
      applied.push(update)
      rows = applyUpdates(rows, [update])
    },
    getGrid: () => grid,
    getRows: () => rows,
    onChange: (next) => (job = next),
  })
  const start = (cells = targets) =>
    runner.start({ prompt: "go", rows, columns: sheet?.columns ?? columns, targets: cells })
  const init = () => (request.mock.calls[0] as unknown as [string, RequestInit])[1]
  return { runner, start, stream, applied, changes, rows: () => rows, request, init, job: () => job, setRows: (next: Sheet["rows"]) => (rows = next) }
}

const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms)

beforeEach(() => void vi.useFakeTimers())
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe("agent runner", () => {
  it("applies cells as they arrive and refuses a second job", async () => {
    const { start, stream, applied, job, request } = setup()
    expect(start()).toBe(true)
    expect(start()).toBe(false)
    await tick()
    expect(job()).toMatchObject({ status: "thinking", filled: 0, total: 3 })
    stream.cells(reply[0])
    await tick()
    expect(applied).toEqual([reply[0]])
    expect(job()).toMatchObject({ status: "running", filled: 1, total: 3 })
    await tick(1000)
    stream.cells(reply[1])
    await tick()
    expect(applied).toHaveLength(2)
    stream.cells(reply[2])
    stream.done()
    await tick(179)
    expect(applied).toHaveLength(2)
    await tick(1)
    expect(applied).toEqual(reply)
    expect(job()).toMatchObject({ status: "done", filled: 3, total: 3, missing: 0 })
    expect(request).toHaveBeenCalledTimes(1)
  })

  it("sends only targeted rows and columns", async () => {
    const { start, init } = setup()
    start([targets[0]!])
    await tick()
    expect(JSON.parse(init().body as string)).toEqual({
      prompt: "go",
      rows: [{ id: "1", cells: { a: "old", b: "" } }],
      targetRowIds: ["1"],
      targetColumnKeys: ["a"],
      columns: [{ key: "a", label: "A", type: "text" }],
    })
  })

  it("pauses before the first cell and mid-stream, keeping what arrives", async () => {
    const { runner, start, stream, applied, job, init, request } = setup()
    start()
    runner.pause()
    await tick()
    stream.cells(reply[0], reply[1])
    await tick(1000)
    expect(applied).toHaveLength(0)
    expect(job()).toMatchObject({ status: "paused", total: 3 })
    runner.resume()
    expect(applied).toHaveLength(1)
    runner.pause()
    stream.cells(reply[2])
    await tick(1000)
    expect(applied).toHaveLength(1)
    expect(init().signal?.aborted).toBe(false)
    runner.resume()
    stream.done()
    await tick(360)
    expect(applied).toEqual(reply)
    expect(job().status).toBe("done")
    expect(request).toHaveBeenCalledTimes(1)
  })

  it("pauses after the stream ended with cells still queued", async () => {
    const { runner, start, stream, applied, job } = setup()
    start()
    await tick()
    stream.cells(...reply)
    stream.done()
    await tick()
    runner.pause()
    await tick(5000)
    expect(applied).toHaveLength(1)
    expect(job().status).toBe("paused")
    runner.resume()
    await tick(360)
    expect(applied).toEqual(reply)
    expect(job().status).toBe("done")
  })

  it("stops: aborts, cancels and applies nothing more", async () => {
    const { runner, start, stream, applied, job, init } = setup()
    start()
    await tick()
    stream.cells(reply[0], reply[1])
    await tick()
    runner.stop()
    expect(init().signal?.aborted).toBe(true)
    stream.cells(reply[2])
    await tick(1000)
    expect(applied).toHaveLength(1)
    expect(job().status).toBe("idle")
    expect(stream.cancel).toHaveBeenCalled()
  })

  it("ignores a stale stream after a new job starts", async () => {
    const first = fakeStream()
    const second = fakeStream()
    const responses = [first.response, second.response]
    const { runner, start, applied } = setup({ respond: async () => responses.shift()! })
    start()
    await tick()
    runner.stop()
    start()
    await tick()
    first.cells(reply[0])
    second.cells(reply[1])
    await tick(1000)
    expect(applied).toEqual([reply[1]])
  })

  it("skips cells the user edits, whether or not a value arrives", async () => {
    const { runner, start, stream, applied, job } = setup()
    start()
    runner.noteUserEdit(targets[1]!)
    runner.noteUserEdit(targets[2]!)
    await tick()
    stream.cells(reply[0], reply[1])
    stream.done()
    await tick(1000)
    expect(applied).toEqual([reply[0]])
    expect(job()).toMatchObject({ status: "done", filled: 1, total: 1, skipped: 2, missing: 0 })
  })

  it("counts targets that got no value, dropping bad and repeated updates", async () => {
    const { start, stream, applied, job } = setup()
    start()
    await tick()
    stream.cells({ rowId: "2", columnKey: "b", value: "no" }, { rowId: "1" }, null, reply[0], {
      ...reply[0]!,
      value: "again",
    })
    stream.done()
    await tick(1000)
    expect(applied).toEqual([reply[0]])
    expect(job()).toMatchObject({ status: "done", filled: 1, total: 3, missing: 2 })
  })

  it.each([
    ["an error event", (s: ReturnType<typeof fakeStream>) => s.error("Model overloaded"), "Model overloaded"],
    ["a cut-off stream", (s: ReturnType<typeof fakeStream>) => s.close(), "The agent's reply was cut off."],
    ["a dropped connection", (s: ReturnType<typeof fakeStream>) => s.fail(), "The agent's reply was cut off."],
  ])("applies queued cells and then reports %s", async (_name, finish, message) => {
    const { start, stream, applied, job } = setup()
    start()
    await tick()
    stream.cells(reply[0], reply[1])
    await tick()
    finish(stream)
    await tick()
    expect(job().status).toBe("running")
    await tick(1000)
    expect(applied).toEqual(reply.slice(0, 2))
    expect(job()).toMatchObject({ status: "error", error: message, filled: 2, missing: 0 })
    expect(start()).toBe(true)
  })

  it("records old values as of each write", async () => {
    const { runner, start, stream, setRows, changes } = setup()
    start()
    await tick()
    runner.pause()
    stream.cells(reply[0], reply[1])
    stream.done()
    await tick()
    setRows([
      { id: "1", cells: { a: "changed", b: "was" } },
      { id: "2", cells: { a: "", b: "" } },
    ])
    runner.resume()
    await tick(1000)
    const runId = changes[0]!.runId
    expect(changes).toEqual([
      { ...targets[0], runId, oldValue: "changed", newValue: "v0" },
      { ...targets[1], runId, oldValue: "was", newValue: "v1" },
    ])
    start([targets[2]!])
    expect(runner.runId()).not.toBe(runId)
  })

  it.each([
    ["boolean", "YES", "true"],
    ["boolean", "1", "true"],
    ["boolean", "False", "false"],
    ["boolean", "no", "false"],
    ["boolean", "0", "false"],
    ["boolean", "maybe", undefined],
    ["currency", "$1,234.50", "1234.50"],
    ["currency", "-$5", "-5"],
    ["number", "12,000", "12000"],
    ["number", "1,2", "1,2"],
    ["currency", "about $5", "about $5"],
    ["text", "$1,000", "$1,000"],
  ] as const)("normalizes %s %s", async (type, value, result) => {
    const { start, stream, applied } = setup({
      sheet: { columns: [{ key: "a", label: "A", type, width: 1 }] },
    })
    start([targets[0]!])
    await tick()
    stream.cells({ ...targets[0], value })
    stream.done()
    await tick()
    expect(applied.map((u) => u.value)).toEqual(result === undefined ? [] : [result])
  })

  it("speeds up to clear a large backlog", async () => {
    const rows = Array.from({ length: 5000 }, (_, i) => ({ id: `${i}`, cells: { a: "" } }))
    const { start, stream, applied, job } = setup({ sheet: { rows } })
    const cells = rows.map((row) => ({ rowId: row.id, columnKey: "a" }))
    start(cells)
    await tick()
    stream.cells(...cells.map((cell) => ({ ...cell, value: "x" })))
    stream.done()
    await tick()
    expect(applied.length).toBeLessThan(5000)
    await tick(20_000)
    expect(applied).toHaveLength(5000)
    expect(job()).toMatchObject({ status: "done", filled: 5000 })
  })

  it.each([
    [async () => Response.json({ error: "Prompt too long" }, { status: 400 }), "Prompt too long"],
    [async () => new Response("", { status: 500 }), "Agent server error (500)"],
    [async () => Promise.reject(new TypeError("failed")), "Can't reach the agent server"],
    [async () => Response.json([]), "unexpected response"],
  ])("reports request errors readably", async (respond, message) => {
    const { start, job } = setup({ respond })
    start()
    await tick(1000)
    expect(job().status).toBe("error")
    expect(job().error).toContain(message)
    expect(start()).toBe(true)
  })
})

it("targets selected cells, or the empty cells of selected rows", () => {
  const sheet: Sheet = { name: "s", columns, rows: [{ id: "1", cells: { a: "x", b: "" } }] }
  expect(selectionTargets(sheet, { rowIds: ["1"], cells: [] })).toEqual([{ rowId: "1", columnKey: "b" }])
  expect(selectionTargets(sheet, { rowIds: ["1"], cells: [targets[0]!] })).toEqual([targets[0]])
})

describe("timeline source", () => {
  const sheet: Partial<Sheet> = {
    columns: [
      { key: "a", label: "Customer", type: "text", width: 1 },
      { key: "b", label: "Category", type: "text", width: 1 },
    ],
  }
  const today = "2026-12-21" // Monday
  const go = (t: ReturnType<typeof setup>, targetRowIds = ["1", "2"]) =>
    t.runner.startTimeline({ prompt: "move", rows: t.rows(), columns: sheet.columns!, today, targetRowIds })
  const answer = (body: unknown) => setup({ sheet: undefined, respond: async () => Response.json(body) })

  it("sends resolved rows and applies each changed field", async () => {
    const t = answer([
      { rowId: "1", scheduledDate: "2026-12-24", durationHours: 4, category: "Remind" },
      { rowId: "2", durationHours: 1 },
      { rowId: "3", durationHours: 1 },
    ])
    expect(go(t)).toBe(true)
    expect(t.job()).toMatchObject({ kind: "timeline", status: "thinking", total: 0 })
    expect(t.start()).toBe(false)
    await tick(1000)
    const body = JSON.parse(t.init().body as string)
    expect(body.today).toBe(today)
    expect(body.targetRowIds).toEqual(["1", "2"])
    expect(body.rows.map((r: { scheduledDate: string }) => r.scheduledDate)).toEqual(["2026-12-21", "2026-12-22"])
    // "b" is the lane column here; row 1 keeps its default 4 hours and row 3 isn't targeted.
    expect(t.applied.map((u) => [u.rowId, u.columnKey, u.value])).toEqual([
      ["1", SCHEDULE_DATE, "2026-12-24"],
      ["1", "b", "Remind"],
      ["2", SCHEDULE_HOURS, "1"],
    ])
    expect(t.changes).toHaveLength(3)
    expect(t.changes[0]).toMatchObject({ oldValue: "", newValue: "2026-12-24" })
    expect(t.job()).toMatchObject({ status: "done", filled: 3, total: 3 })
  })

  it("skips what the user edited while waiting, and paces the rest under pause", async () => {
    const t = answer([{ rowId: "1", durationHours: 1 }, { rowId: "2", durationHours: 1 }])
    go(t)
    t.runner.noteUserEdit({ rowId: "1", columnKey: SCHEDULE_HOURS })
    t.runner.pause()
    await tick(1000)
    expect(t.applied).toHaveLength(0)
    expect(t.job()).toMatchObject({ status: "paused", total: 1, skipped: 1 })
    t.runner.resume()
    await tick(1000)
    expect(t.applied.map((u) => u.rowId)).toEqual(["2"])
    expect(t.job().status).toBe("done")
  })

  it("says when nothing matched", async () => {
    const t = answer([])
    go(t)
    await tick()
    expect(t.job()).toMatchObject({ status: "done", total: 0, note: "No blocks matched that instruction." })
  })

  it("stops without applying a late reply", async () => {
    const t = answer([{ rowId: "1", durationHours: 1 }])
    go(t)
    t.runner.stop()
    await tick(1000)
    expect(t.applied).toHaveLength(0)
    expect(t.job().status).toBe("idle")
  })

  it.each([
    [async () => Response.json({ updates: [] }), "unexpected response"],
    [async () => Response.json([{ rowId: 1 }]), "unexpected response"],
    [async () => Response.json([{ rowId: "1", durationHours: "2" }]), "unexpected response"],
    [async () => Response.json({ error: "Model overloaded" }, { status: 502 }), "Model overloaded"],
  ])("reports bad replies", async (respond, text) => {
    const t = setup({ respond })
    go(t)
    await tick()
    expect(t.job().status).toBe("error")
    expect(t.job().error).toContain(text)
  })
})

describe("workflow agent", () => {
  const request = {
    prompt: "add a filter",
    workflow: { nodes: [], edges: [] },
    selectedNodeIds: ["a"],
    columns: [],
  }
  const connect = (to: string) => ({ action: "connect", from: "a", to })

  function start(reply: unknown, applies: (to: string) => boolean = () => true) {
    let job!: RunnerJob
    const applied: string[] = []
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => Response.json(reply))
    vi.stubGlobal("fetch", fetch)
    const runner = createAgentRunner({
      getGrid: () => null,
      getRows: () => [],
      onChange: (next) => (job = next),
      mutationDelayMs: 100,
      applyMutation: (mutation) => {
        const { to } = mutation as { to: string }
        applied.push(to)
        return applies(to)
      },
    })
    expect(runner.startWorkflow(request)).toBe(true)
    return { runner, applied, fetch, job: () => job }
  }

  it("applies mutations one at a time and counts the ones that changed something", async () => {
    const t = start([connect("b"), connect("no"), connect("c")], (to) => to !== "no")
    expect(t.runner.runId()).toBeNull()
    await tick()
    expect(t.fetch.mock.calls[0]![0]).toBe("/api/agent-workflow")
    expect(JSON.parse(t.fetch.mock.calls[0]![1].body as string)).toEqual(request)
    expect(t.applied).toEqual(["b"])
    expect(t.job()).toMatchObject({ kind: "workflow", status: "running", filled: 1, total: 3 })
    t.runner.pause()
    await tick(1000)
    expect(t.applied).toEqual(["b"])
    t.runner.resume()
    await tick(1000)
    expect(t.job()).toMatchObject({ status: "done", filled: 2, total: 2 })
    expect(t.job().note).toBeUndefined()
  })

  it("notes when nothing changed, and rejects a reply that isn't mutations", async () => {
    const none = start([])
    await tick()
    expect(none.job()).toMatchObject({ status: "done", note: "Nothing on the canvas changed" })
    const bad = start([{ action: "add_node", node: { kind: "nope" } }])
    await tick()
    expect(bad.job()).toMatchObject({
      status: "error",
      error: "The agent server sent an unexpected response.",
    })
    expect(bad.applied).toEqual([])
  })

  it("stops between changes and settles finished()", async () => {
    const t = start([connect("b"), connect("c")])
    const ended = t.runner.finished()
    await tick()
    t.runner.stop()
    await tick(1000)
    expect(t.applied).toEqual(["b"])
    await expect(ended).resolves.toMatchObject({ status: "idle" })
  })
})
