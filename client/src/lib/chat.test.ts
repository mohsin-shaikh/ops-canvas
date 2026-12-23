import { describe, expect, it } from "vitest"
import type { ChatEntry } from "../types/chat"
import type { FlowRun } from "../types/workflow"
import type { Sheet } from "../types/workspace"
import type { RunnerJob } from "./agent-actions"
import { SCHEDULE_DATE, SCHEDULE_HOURS } from "./schedule"
import {
  finishEntry,
  flowText,
  jobText,
  linksFor,
  maxEntries,
  setOutcome,
  startEntry,
  touchCells,
  touchNodes,
} from "./chat"

const base = { id: "a", prompt: "Fill it", kind: "fill" as const, dry: false }

function entry(overrides: Partial<ChatEntry> = {}): ChatEntry {
  return { ...base, status: "done", text: "", cells: [], nodeIds: [], ...overrides }
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) deepFreeze(child)
    Object.freeze(value)
  }
  return value
}

const job = (overrides: Partial<RunnerJob> = {}): RunnerJob => ({
  kind: "fill",
  status: "done",
  filled: 0,
  total: 0,
  skipped: 0,
  missing: 0,
  ...overrides,
})

const sheet: Sheet = {
  name: "Overdue",
  columns: [
    { key: "customer", label: "Customer", type: "text", width: 1 },
    { key: "category", label: "Category", type: "text", width: 1 },
    { key: "followUp", label: "Follow-up", type: "text", width: 1 },
  ],
  rows: [
    { id: "r1", cells: {} },
    { id: "r2", cells: {} },
    { id: "r3", cells: {} },
  ],
}

describe("startEntry", () => {
  it("adds a working entry with nothing touched yet", () => {
    const next = startEntry([], base)
    expect(next).toEqual([{ ...base, status: "working", text: "", cells: [], nodeIds: [] }])
  })

  it("appends after the existing entries", () => {
    const first = startEntry([], base)
    const next = startEntry(first, { ...base, id: "b" })
    expect(next.map((e) => e.id)).toEqual(["a", "b"])
  })

  it("drops the oldest entries past the limit", () => {
    let entries: ChatEntry[] = []
    for (let i = 0; i < maxEntries + 5; i++) entries = startEntry(entries, { ...base, id: `e${i}` })
    expect(entries).toHaveLength(maxEntries)
    expect(entries[0]?.id).toBe("e5")
    expect(entries.at(-1)?.id).toBe(`e${maxEntries + 4}`)
  })

  it("sends a known id back to working, keeping its cells, nodes and place", () => {
    let entries = startEntry([], base)
    entries = startEntry(entries, { ...base, id: "b", prompt: "Other" })
    entries = touchCells(entries, "a", [{ rowId: "r1", columnKey: "category" }])
    entries = touchNodes(entries, "a", ["n1"])
    entries = finishEntry(entries, "a", "error", "Broke")
    entries = setOutcome(entries, ["a"], "discarded")

    const retried = startEntry(entries, { ...base, prompt: "Try again" })
    expect(retried.map((e) => e.id)).toEqual(["a", "b"])
    expect(retried[0]).toEqual({
      id: "a",
      prompt: "Try again",
      kind: "fill",
      dry: false,
      status: "working",
      text: "",
      cells: [{ rowId: "r1", columnKey: "category" }],
      nodeIds: ["n1"],
    })
    expect(retried[0]).not.toHaveProperty("outcome")
  })

  it("does not mutate its input", () => {
    const entries = deepFreeze(startEntry([], base))
    expect(() => startEntry(entries, { ...base, id: "b" })).not.toThrow()
    expect(() => startEntry(entries, base)).not.toThrow()
    expect(entries[0]?.status).toBe("working")
  })
})

describe("touchCells", () => {
  it("records each cell once, in the order given", () => {
    let entries = startEntry([], base)
    entries = touchCells(entries, "a", [
      { rowId: "r1", columnKey: "category" },
      { rowId: "r1", columnKey: "category" },
      { rowId: "r2", columnKey: "category" },
    ])
    entries = touchCells(entries, "a", [{ rowId: "r2", columnKey: "category" }, { rowId: "r1", columnKey: "followUp" }])
    expect(entries[0]?.cells).toEqual([
      { rowId: "r1", columnKey: "category" },
      { rowId: "r2", columnKey: "category" },
      { rowId: "r1", columnKey: "followUp" },
    ])
  })

  it("returns the same array when every cell is already there", () => {
    const entries = touchCells(startEntry([], base), "a", [{ rowId: "r1", columnKey: "category" }])
    expect(touchCells(entries, "a", [{ rowId: "r1", columnKey: "category" }])).toBe(entries)
    expect(touchCells(entries, "a", [])).toBe(entries)
  })

  it("ignores an unknown id, returning the same array", () => {
    const entries = startEntry([], base)
    expect(touchCells(entries, "missing", [{ rowId: "r1", columnKey: "category" }])).toBe(entries)
  })

  it("leaves other entries and the input untouched", () => {
    const entries = deepFreeze(startEntry(startEntry([], base), { ...base, id: "b" }))
    const next = touchCells(entries, "b", [{ rowId: "r1", columnKey: "category" }])
    expect(next[0]).toBe(entries[0])
    expect(next[1]?.cells).toEqual([{ rowId: "r1", columnKey: "category" }])
    expect(entries[1]?.cells).toEqual([])
  })

  it("stays quick when called once per cell for thousands of cells", () => {
    let entries = startEntry([], base)
    const started = performance.now()
    for (let i = 0; i < 5000; i++) entries = touchCells(entries, "a", [{ rowId: `r${i}`, columnKey: "category" }])
    const elapsed = performance.now() - started
    expect(entries[0]?.cells).toHaveLength(5000)
    expect(elapsed).toBeLessThan(2000)
  })
})

describe("touchNodes", () => {
  it("records each step once", () => {
    let entries = startEntry([], base)
    entries = touchNodes(entries, "a", ["n1", "n1", "n2"])
    entries = touchNodes(entries, "a", ["n2", "n3"])
    expect(entries[0]?.nodeIds).toEqual(["n1", "n2", "n3"])
  })

  it("returns the same array when nothing is new or the id is unknown", () => {
    const entries = touchNodes(startEntry([], base), "a", ["n1"])
    expect(touchNodes(entries, "a", ["n1"])).toBe(entries)
    expect(touchNodes(entries, "missing", ["n9"])).toBe(entries)
  })
})

describe("finishEntry", () => {
  it("ends a working entry with its status and text", () => {
    const entries = finishEntry(startEntry([], base), "a", "stopped", "Stopped. Filled 1 cell in 1 row.")
    expect(entries[0]).toMatchObject({ status: "stopped", text: "Stopped. Filled 1 cell in 1 row." })
  })

  it("leaves an entry that already ended alone", () => {
    const entries = finishEntry(startEntry([], base), "a", "done", "Filled 2 cells in 1 row.")
    expect(finishEntry(entries, "a", "error", "Late")).toBe(entries)
  })

  it("returns the same array for an unknown id", () => {
    const entries = startEntry([], base)
    expect(finishEntry(entries, "missing", "done", "x")).toBe(entries)
  })

  it("does not mutate its input", () => {
    const entries = deepFreeze(startEntry([], base))
    const next = finishEntry(entries, "a", "done", "ok")
    expect(next).not.toBe(entries)
    expect(entries[0]?.status).toBe("working")
  })
})

describe("setOutcome", () => {
  it("sets the outcome on each listed entry", () => {
    let entries = startEntry([], base)
    entries = startEntry(entries, { ...base, id: "b" })
    entries = startEntry(entries, { ...base, id: "c" })
    const next = setOutcome(entries, ["a", "c"], "approved")
    expect(next.map((e) => e.outcome)).toEqual(["approved", undefined, "approved"])
  })

  it("returns the same array when nothing changes", () => {
    const entries = setOutcome(startEntry([], base), ["a"], "undone")
    expect(setOutcome(entries, ["a"], "undone")).toBe(entries)
    expect(setOutcome(entries, ["missing"], "applied")).toBe(entries)
    expect(setOutcome(entries, [], "applied")).toBe(entries)
  })

  it("does not mutate its input", () => {
    const entries = deepFreeze(startEntry([], base))
    expect(setOutcome(entries, ["a"], "discarded")[0]?.outcome).toBe("discarded")
    expect(entries[0]?.outcome).toBeUndefined()
  })
})

describe("jobText", () => {
  const fillEntry = (cells: [string, string][], overrides: Partial<ChatEntry> = {}) =>
    entry({ cells: cells.map(([rowId, columnKey]) => ({ rowId, columnKey })), ...overrides })

  it("describes a filled sheet in rows", () => {
    const e = fillEntry([["r1", "a"], ["r1", "b"], ["r2", "a"]])
    expect(jobText(job({ filled: 31 }), e)).toBe("Filled 3 cells in 2 rows.")
  })

  it("uses singulars for one cell and one row", () => {
    const e = fillEntry([["r1", "a"]])
    expect(jobText(job({ filled: 1 }), e)).toBe("Filled 1 cell in 1 row.")
  })

  it("says so when the answers matched what was there", () => {
    const e = entry({ cells: [] })
    expect(jobText(job({ filled: 3 }), e)).toBe("No cells changed.")
    expect(jobText(job({ filled: 3 }), { ...e, dry: true })).toBe("No cells would change.")
    expect(jobText(job({ kind: "timeline", filled: 3 }), e)).toBe("No follow-ups changed.")
  })

  it("says how many got no value and how many were skipped", () => {
    const e = fillEntry([["r1", "a"]])
    expect(jobText(job({ filled: 1, missing: 2, skipped: 1 }), e)).toBe(
      "Filled 1 cell in 1 row. 2 got no value. 1 skipped because you edited it."
    )
  })

  it("only adds the no-value and skipped parts when they are not zero", () => {
    const e = fillEntry([["r1", "a"]])
    expect(jobText(job({ filled: 1, missing: 1 }), e)).toBe("Filled 1 cell in 1 row. 1 got no value.")
    expect(jobText(job({ filled: 1, skipped: 1 }), e)).toBe(
      "Filled 1 cell in 1 row. 1 skipped because you edited it."
    )
  })

  it("says previewed for a dry run", () => {
    const e = fillEntry([["r1", "a"], ["r2", "a"]], { dry: true })
    expect(jobText(job({ filled: 2 }), e)).toBe("Previewed 2 cells in 2 rows.")
  })

  it("counts timeline follow-ups by distinct rows", () => {
    const e = fillEntry([["r1", SCHEDULE_DATE], ["r1", SCHEDULE_HOURS], ["r2", SCHEDULE_DATE]], {
      kind: "timeline",
    })
    expect(jobText(job({ kind: "timeline", filled: 3 }), e)).toBe("Changed 2 follow-ups.")
  })

  it("uses the singular for one follow-up and the dry wording", () => {
    const one = fillEntry([["r1", SCHEDULE_DATE]], { kind: "timeline" })
    expect(jobText(job({ kind: "timeline", filled: 1 }), one)).toBe("Changed 1 follow-up.")
    const dry = fillEntry([["r1", SCHEDULE_DATE], ["r2", SCHEDULE_DATE]], { kind: "timeline", dry: true })
    expect(jobText(job({ kind: "timeline", filled: 2 }), dry)).toBe("Previewed changes to 2 follow-ups.")
  })

  it("describes flow edits on the canvas", () => {
    const e = entry({ kind: "workflow" })
    expect(jobText(job({ kind: "workflow", filled: 3 }), e)).toBe("Made 3 changes to the flow.")
    expect(jobText(job({ kind: "workflow", filled: 1 }), e)).toBe("Made 1 change to the flow.")
  })

  it("uses the note in place of the rest when present", () => {
    const e = fillEntry([["r1", "a"]])
    expect(jobText(job({ filled: 1, missing: 1, note: "No rows matched." }), e)).toBe("No rows matched.")
  })

  it("says what was done when stopped", () => {
    const e = fillEntry([["r1", "a"], ["r2", "a"]])
    expect(jobText(job({ status: "idle", filled: 2 }), e)).toBe("Stopped. Filled 2 cells in 2 rows.")
  })

  it("says nothing changed when stopped before any change", () => {
    expect(jobText(job({ status: "idle", filled: 0 }), entry())).toBe("Stopped before anything changed.")
  })

  it("returns the job error", () => {
    expect(jobText(job({ status: "error", error: "The agent server sent an unexpected response." }), entry())).toBe(
      "The agent server sent an unexpected response."
    )
  })

  it("has a fallback when the error is empty", () => {
    expect(jobText(job({ status: "error" }), entry())).toBe("The job failed.")
  })

  it("does not mutate the job or entry", () => {
    const j = deepFreeze(job({ filled: 1 }))
    const e = deepFreeze(fillEntry([["r1", "a"]]))
    expect(() => jobText(j, e)).not.toThrow()
  })
})

describe("flowText", () => {
  const run = (overrides: Partial<FlowRun> = {}): FlowRun => ({
    status: "done",
    done: 4,
    total: 4,
    steps: {},
    ...overrides,
  })

  it("says the steps ran", () => {
    expect(flowText(run(), entry({ kind: "flow" }))).toBe("Ran 4 steps.")
  })

  it("adds the filled cell count when there are cells", () => {
    const e = entry({ kind: "flow", cells: [{ rowId: "r1", columnKey: "a" }] })
    expect(flowText(run(), e)).toBe("Ran 4 steps. Filled 1 cell.")
    const many = entry({ kind: "flow", cells: [{ rowId: "r1", columnKey: "a" }, { rowId: "r2", columnKey: "a" }] })
    expect(flowText(run(), many)).toBe("Ran 4 steps. Filled 2 cells.")
  })

  it("says previewed for a dry flow", () => {
    const e = entry({ kind: "flow", dry: true, cells: [{ rowId: "r1", columnKey: "a" }] })
    expect(flowText(run(), e)).toBe("Ran 4 steps. Previewed 1 cell.")
  })

  it("says how far a stopped run got", () => {
    expect(flowText(run({ status: "idle", done: 2 }), entry({ kind: "flow" }))).toBe("Stopped after 2 of 4 steps.")
  })

  it("returns the run's error", () => {
    expect(flowText(run({ status: "error", error: "Filter failed." }), entry({ kind: "flow" }))).toBe("Filter failed.")
  })
})

describe("linksFor", () => {
  const nodes = new Set(["n1", "n2"])

  it("groups cells by column in sheet order with counts", () => {
    const e = entry({
      cells: [
        { rowId: "r1", columnKey: "followUp" },
        { rowId: "r1", columnKey: "category" },
        { rowId: "r2", columnKey: "category" },
      ],
    })
    expect(linksFor(e, sheet, nodes)).toEqual([
      {
        id: "cell:category",
        label: "Category",
        detail: "2 cells",
        target: {
          view: "grid",
          cells: [
            { rowId: "r1", columnKey: "category" },
            { rowId: "r2", columnKey: "category" },
          ],
        },
      },
      {
        id: "cell:followUp",
        label: "Follow-up",
        detail: "1 cell",
        target: { view: "grid", cells: [{ rowId: "r1", columnKey: "followUp" }] },
      },
    ])
  })

  it("puts schedule cells in one Action Timeline link by distinct rows", () => {
    const e = entry({
      cells: [
        { rowId: "r1", columnKey: SCHEDULE_DATE },
        { rowId: "r1", columnKey: SCHEDULE_HOURS },
        { rowId: "r3", columnKey: SCHEDULE_DATE },
      ],
    })
    expect(linksFor(e, sheet, nodes)).toEqual([
      {
        id: "timeline",
        label: "Action Timeline",
        detail: "2 follow-ups",
        target: { view: "timeline", rowIds: ["r1", "r3"] },
      },
    ])
  })

  it("uses the singular for one follow-up", () => {
    const e = entry({ cells: [{ rowId: "r1", columnKey: SCHEDULE_HOURS }] })
    expect(linksFor(e, sheet, nodes)[0]?.detail).toBe("1 follow-up")
  })

  it("leaves out rows and columns that no longer exist", () => {
    const e = entry({
      cells: [
        { rowId: "gone", columnKey: "category" },
        { rowId: "r1", columnKey: "removed" },
        { rowId: "gone", columnKey: SCHEDULE_DATE },
        { rowId: "r2", columnKey: "category" },
      ],
    })
    expect(linksFor(e, sheet, nodes)).toEqual([
      {
        id: "cell:category",
        label: "Category",
        detail: "1 cell",
        target: { view: "grid", cells: [{ rowId: "r2", columnKey: "category" }] },
      },
    ])
  })

  it("gives no link for an empty group", () => {
    expect(linksFor(entry(), sheet, nodes)).toEqual([])
    const gone = entry({ cells: [{ rowId: "gone", columnKey: "category" }] })
    expect(linksFor(gone, sheet, nodes)).toEqual([])
  })

  it("links the entry's canvas steps that still exist", () => {
    const e = entry({ kind: "fill", nodeIds: ["n1", "deleted"] })
    expect(linksFor(e, sheet, nodes)).toEqual([
      {
        id: "automation",
        label: "Automation Canvas",
        detail: "1 step",
        target: { view: "automation", nodeIds: ["n1"] },
      },
    ])
  })

  it("gives a flow a last link to every current node", () => {
    const e = entry({
      kind: "flow",
      cells: [{ rowId: "r1", columnKey: "category" }],
      nodeIds: ["n1"],
    })
    const links = linksFor(e, sheet, new Set(["n1", "n2", "n3"]))
    expect(links.map((link) => link.id)).toEqual(["cell:category", "automation"])
    expect(links.at(-1)).toEqual({
      id: "automation",
      label: "Automation Canvas",
      detail: "Flow",
      target: { view: "automation", nodeIds: ["n1", "n2", "n3"] },
    })
  })

  it("gives a flow no canvas link when there are no nodes", () => {
    expect(linksFor(entry({ kind: "flow" }), sheet, new Set())).toEqual([])
  })

  it("still links an undone or discarded entry", () => {
    const e = entry({ cells: [{ rowId: "r1", columnKey: "category" }], outcome: "undone" })
    expect(linksFor(e, sheet, nodes)).toHaveLength(1)
    expect(linksFor({ ...e, outcome: "discarded" }, sheet, nodes)).toHaveLength(1)
  })

  it("does not mutate its input", () => {
    const e = deepFreeze(entry({ cells: [{ rowId: "r1", columnKey: "category" }], nodeIds: ["n1"] }))
    const frozenSheet = deepFreeze(structuredClone(sheet))
    expect(() => linksFor(e, frozenSheet, deepFreeze(new Set(nodes)))).not.toThrow()
  })
})
