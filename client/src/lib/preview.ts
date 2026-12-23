import type { CellUpdate, OpsColumn, Sheet } from "../types/workspace"
import { historyKey } from "./history"
import { applyUpdates, readValue } from "./schedule"

/** What dry runs would change. The sheet itself stays as it is until this is applied. */
export interface Preview {
  /** historyKey -> the proposed value, in the order first proposed. */
  cells: ReadonlyMap<string, CellUpdate>
  /** Columns the runs would add. */
  columns: OpsColumn[]
}

export const emptyPreview: Preview = { cells: new Map(), columns: [] }

export const hasPreview = ({ cells, columns }: Preview) => cells.size > 0 || columns.length > 0

const newColumns = (sheet: Sheet, preview: Preview) =>
  preview.columns.filter((column) => !sheet.columns.some((item) => item.key === column.key))

/** The sheet with the preview laid over it. */
export function previewedSheet(sheet: Sheet, preview: Preview): Sheet {
  if (!hasPreview(preview)) return sheet
  const added = newColumns(sheet, preview)
  return {
    ...sheet,
    columns: added.length ? [...sheet.columns, ...added] : sheet.columns,
    rows: applyUpdates(sheet.rows, [...preview.cells.values()]),
  }
}

/** Previewed cell -> what the sheet holds now. */
export function previousValues(sheet: Sheet, preview: Preview): ReadonlyMap<string, string> {
  const byId = new Map(sheet.rows.map((row) => [row.id, row]))
  return new Map(
    [...preview.cells].map(([key, { rowId, columnKey }]) => {
      const row = byId.get(rowId)
      return [key, row ? readValue(row, columnKey) : ""]
    })
  )
}

/** Proposes a value. One the sheet already holds is no change, so it leaves the preview. */
export function propose(sheet: Sheet, preview: Preview, update: CellUpdate): Preview {
  const row = sheet.rows.find((item) => item.id === update.rowId)
  if (!row) return preview
  const key = historyKey(update.rowId, update.columnKey)
  const isNew = newColumns(sheet, preview).some((column) => column.key === update.columnKey)
  const cells = new Map(preview.cells)
  if (!isNew && readValue(row, update.columnKey) === update.value) cells.delete(key)
  else cells.set(key, update)
  return { ...preview, cells }
}

/** Takes cells out. Nothing left to show drops the proposed columns too. */
export function dropPreviewed(preview: Preview, drop: (cell: CellUpdate) => boolean): Preview {
  const cells = new Map([...preview.cells].filter(([, cell]) => !drop(cell)))
  if (cells.size === preview.cells.size) return preview
  return cells.size ? { ...preview, cells } : emptyPreview
}
