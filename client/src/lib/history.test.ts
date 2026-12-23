import { describe, expect, it } from "vitest"
import { approveAll, canUndo, emptyHistory, noteUserEdit, pending, record, undoLast, type HistoryState } from "./history"

function sheet() {
  let state: HistoryState = emptyHistory
  const values = new Map<string, string>()
  const read = (rowId: string, columnKey: string) => values.get(`${rowId}:${columnKey}`) ?? ""
  return {
    agent(runId: string, rowId: string, newValue: string) {
      const oldValue = read(rowId, "a")
      values.set(`${rowId}:a`, newValue)
      state = record(state, { runId, rowId, columnKey: "a", oldValue, newValue })
    },
    user(rowId: string, value: string) {
      values.set(`${rowId}:a`, value)
      state = noteUserEdit(state, rowId, "a")
    },
    approve: () => (state = approveAll(state)),
    undo() {
      const result = undoLast(state, read)
      state = result.state
      for (const u of result.updates) values.set(`${u.rowId}:${u.columnKey}`, u.value)
      return result.updates.length
    },
    value: (rowId: string) => read(rowId, "a"),
    pending: () => Object.fromEntries(pending(state)),
    state: () => state,
  }
}

describe("history", () => {
  it("keeps the earliest unreviewed value and undoes run by run", () => {
    const s = sheet()
    s.agent("1", "x", "one")
    s.agent("1", "y", "why")
    s.agent("2", "x", "two")
    expect(s.pending()).toEqual({ "x:a": "", "y:a": "" })
    expect(s.undo()).toBe(1)
    expect(s.value("x")).toBe("one")
    expect(s.pending()).toEqual({ "x:a": "", "y:a": "" })
    expect(s.undo()).toBe(2)
    expect([s.value("x"), s.value("y")]).toEqual(["", ""])
    expect(s.pending()).toEqual({})
    expect(canUndo(s.state())).toBe(false)
    expect(s.undo()).toBe(0)
  })

  it("leaves cells the user edited, even through a later run", () => {
    const s = sheet()
    s.agent("1", "x", "one")
    s.user("x", "mine")
    expect(s.pending()).toEqual({})
    s.agent("2", "x", "two")
    expect(s.pending()).toEqual({ "x:a": "mine" })
    s.undo()
    expect(s.value("x")).toBe("mine")
    expect(s.pending()).toEqual({})
    expect(s.undo()).toBe(0)
    expect(s.value("x")).toBe("mine")
  })

  it("leaves a user edit that matches what the agent wrote", () => {
    const s = sheet()
    s.agent("1", "x", "one")
    s.user("x", "one")
    expect(s.undo()).toBe(0)
    expect(s.value("x")).toBe("one")
  })

  it("undoes after approval, without reviving approved highlights", () => {
    const s = sheet()
    s.agent("1", "x", "one")
    s.approve()
    expect(s.pending()).toEqual({})
    s.agent("2", "x", "two")
    expect(s.pending()).toEqual({ "x:a": "one" })
    s.undo()
    expect(s.pending()).toEqual({})
    expect(s.undo()).toBe(1)
    expect(s.value("x")).toBe("")
  })

  it("skips a run with nothing left to restore", () => {
    const s = sheet()
    s.agent("1", "x", "one")
    s.agent("2", "y", "two")
    s.user("y", "mine")
    expect(s.undo()).toBe(1)
    expect([s.value("x"), s.value("y")]).toEqual(["", "mine"])
  })

  it("keeps identity when nothing changes, and leaves older states alone", () => {
    const s = sheet()
    s.agent("1", "x", "one")
    const before = s.state()
    s.user("unknown", "v")
    s.agent("1", "x", "one")
    expect(s.state()).toBe(before)
    s.agent("1", "y", "two")
    expect(pending(before).size).toBe(1)
    expect(pending(s.state()).size).toBe(2)
  })

  it("takes 5000 changes one at a time", () => {
    let state = emptyHistory
    const started = performance.now()
    for (let i = 0; i < 5000; i++)
      state = record(state, { runId: "1", rowId: `${i}`, columnKey: "a", oldValue: "", newValue: "v" })
    const recorded = performance.now() - started
    const result = undoLast(state, () => "v")
    const total = performance.now() - started
    console.log(`history: record 5000 ${recorded.toFixed(0)}ms, undo ${(total - recorded).toFixed(0)}ms`)
    expect(pending(state).size).toBe(5000)
    expect(result.updates).toHaveLength(5000)
    expect(pending(result.state).size).toBe(0)
    expect(total).toBeLessThan(2000)
  })
})

describe("approved changes", () => {
  const change = (oldValue: string, newValue: string, runId = "r") => ({
    runId,
    rowId: "1",
    columnKey: "a",
    oldValue,
    newValue,
  })

  it("never wait for review but can be undone", () => {
    const state = record(emptyHistory, change("", "A"), { approved: true })
    expect(pending(state).size).toBe(0)
    expect(undoLast(state, () => "A").updates).toEqual([{ rowId: "1", columnKey: "a", value: "" }])
  })

  it("are the value a later risky change waits against", () => {
    let state = record(emptyHistory, change("", "A"), { approved: true })
    state = record(state, change("A", "B", "s"))
    expect(pending(state).get("1:a")).toBe("A")
    // Undoing the risky run leaves only the approved change, so nothing waits.
    expect(pending(undoLast(state, () => "B").state).size).toBe(0)
  })
})
