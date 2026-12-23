import { describe, expect, it } from "vitest"
import type { Sheet } from "../types/workspace"
import { dropPreviewed, emptyPreview, previewedSheet, previousValues, propose } from "./preview"

const sheet: Sheet = {
  name: "S",
  columns: [{ key: "a", label: "A", type: "text", width: 1 }],
  rows: [{ id: "1", cells: { a: "old" } }],
}
const update = (value: string, columnKey = "a") => ({ rowId: "1", columnKey, value })

describe("preview", () => {
  it("lays proposed values over the sheet without changing it", () => {
    const preview = propose(sheet, emptyPreview, update("new"))
    expect(previewedSheet(sheet, preview).rows[0]!.cells.a).toBe("new")
    expect(sheet.rows[0]!.cells.a).toBe("old")
    expect(previousValues(sheet, preview).get("1:a")).toBe("old")
  })

  it("drops a proposal that matches the sheet", () => {
    const preview = propose(sheet, propose(sheet, emptyPreview, update("new")), update("old"))
    expect(preview.cells.size).toBe(0)
  })

  it("keeps blank proposals in a new column, and drops the column with its last cell", () => {
    const column = { key: "b", label: "B", type: "text" as const, width: 1 }
    const preview = propose(sheet, { ...emptyPreview, columns: [column] }, update("", "b"))
    expect(previewedSheet(sheet, preview).columns).toHaveLength(2)
    expect(preview.cells.size).toBe(1)
    expect(dropPreviewed(preview, () => true)).toBe(emptyPreview)
  })
})
