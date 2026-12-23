import { describe, expect, it } from "vitest"
import {
  addWorkdays, applyUpdates, fromTimelineUpdate, isIsoDate, readValue, resolveSchedule,
  SCHEDULE_DATE, SCHEDULE_HOURS, startOfWeek, timelineColumns, toWorkday, workdaysBetween,
} from "./schedule"
import { sampleSheet } from "./sample-data"

describe("workdays", () => {
  it("skips weekends in both directions", () => {
    expect(addWorkdays("2026-12-25", 1)).toBe("2026-12-28")
    expect(addWorkdays("2026-12-28", -1)).toBe("2026-12-25")
    expect(toWorkday("2026-12-26")).toBe("2026-12-28")
    expect(startOfWeek("2026-12-27")).toBe("2026-12-21")
  })
  it("workdaysBetween inverts addWorkdays", () => {
    for (let n = -30; n <= 30; n++)
      expect(workdaysBetween("2026-12-23", addWorkdays("2026-12-23", n))).toBe(n)
  })
  it("rejects impossible dates", () => {
    expect(isIsoDate("2026-02-30")).toBe(false)
    expect(isIsoDate("Thursday")).toBe(false)
  })
})

describe("rows", () => {
  const row = { id: "r", cells: { a: "1" } }
  it("defaults to working days and keeps set values", () => {
    expect(resolveSchedule(row, 1, "2026-12-25").scheduledDate).toBe("2026-12-28")
    expect(resolveSchedule({ ...row, durationHours: 2 }, 0, "2026-12-25").durationHours).toBe(2)
  })
  it("writes and restores cells and schedule fields", () => {
    const other = { id: "s", cells: {} }
    const next = applyUpdates([row, other], [
      { rowId: "r", columnKey: SCHEDULE_DATE, value: "2026-12-26" },
      { rowId: "r", columnKey: SCHEDULE_HOURS, value: "99" },
      { rowId: "r", columnKey: "a", value: "2" },
    ])
    expect(next[0]).toEqual({ id: "r", cells: { a: "2" }, scheduledDate: "2026-12-28", durationHours: 40 })
    expect(next[1]).toBe(other)
    const [undone] = applyUpdates(next, [{ rowId: "r", columnKey: SCHEDULE_DATE, value: "" }])
    expect(readValue(undone!, SCHEDULE_DATE)).toBe("")
  })
  it("drops invalid agent values", () => {
    expect(fromTimelineUpdate({ rowId: "r", scheduledDate: "soon", durationHours: -1, category: "x" }, undefined)).toEqual([])
  })
  it("finds the sample columns", () => {
    const found = timelineColumns(sampleSheet.columns)
    expect(Object.values(found).map((c) => c?.key)).toEqual(["customer", "category", "amount", "overdue", "followUp"])
  })
})
