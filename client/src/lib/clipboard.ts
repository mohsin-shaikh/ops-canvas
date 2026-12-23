import type { OpsColumn, OpsRow, Sheet } from "../types/workspace"
import {
  DURATION_LABEL,
  isBooleanText,
  isNumberText,
  isScheduleHours,
  normalizeCell,
  SCHEDULE_DATE_LABEL,
  sheetFromRecords,
  splitRecords,
} from "./csv"
import { clampHours, isIsoDate, toWorkday } from "./schedule"

export type Paste =
  | { mode: "append"; rows: OpsRow[] }
  | { mode: "replace"; sheet: Sheet }

const PASTED_NAME = "Pasted table"

/** Where a pasted header cell goes: a sheet column, a schedule field, or nowhere. */
type Target = { kind: "column"; column: OpsColumn } | { kind: "date" } | { kind: "hours" }

/** Letters and digits only, lowercase, so "Follow-Up Action" matches "follow up action". */
const normalizeLabel = (label: string) => label.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "")

const DATE_PATTERNS = [
  /^\d{1,2}\/\d{1,2}\/\d{2,4}$/,
  /^\d{1,2}-\d{1,2}-\d{2,4}$/,
  /^[A-Za-z]{3,9}\.? \d{1,2},? \d{4}$/,
]

function isDateText(value: string): boolean {
  return isIsoDate(value) || DATE_PATTERNS.some((pattern) => pattern.test(value))
}

/** The number of columns the table really uses: trailing columns that are blank everywhere are dropped. */
function usedWidth(rows: string[][]): number {
  let width = 0
  for (const row of rows) {
    for (let i = row.length; i > width; i--) {
      if (row[i - 1] !== "") {
        width = i
        break
      }
    }
  }
  return width
}

/** Whether a first row looks like values rather than column names. */
function looksLikeData(first: string[]): boolean {
  const filled = first.filter((v) => v !== "")
  if (filled.length < first.length) return true
  if (new Set(filled).size < filled.length) return true
  return filled.some((v) => isBooleanText(v) || isNumberText(v) || isDateText(v))
}

/** Maps each pasted header cell to a column or schedule field. Unknown or blank cells map to null. */
function mapHeader(head: string[], body: string[][], columns: OpsColumn[]): (Target | null)[] {
  const used = new Set<string>()
  return head.map((label, i) => {
    const key = normalizeLabel(label)
    if (key === "") return null

    const column = columns.find((c) => !used.has(c.key) && normalizeLabel(c.label) === key)
    if (column) {
      used.add(column.key)
      return { kind: "column", column }
    }

    // Schedule headers only count when every value in them is valid. Otherwise they stay unknown.
    const values = body.map((row) => row[i] ?? "").filter((v) => v !== "")
    if (key === normalizeLabel(SCHEDULE_DATE_LABEL) && values.every(isIsoDate)) return { kind: "date" }
    if (key === normalizeLabel(DURATION_LABEL) && values.every(isScheduleHours)) return { kind: "hours" }
    return null
  })
}

function highestRowNumber(rows: OpsRow[]): number {
  let highest = 0
  for (const row of rows) {
    const match = /^row-(\d+)$/.exec(row.id)
    if (match) highest = Math.max(highest, Number(match[1]))
  }
  return highest
}

/** Turns pasted cells into rows of the sheet. Ids continue after the sheet's highest row-N. */
function toRows(source: string[][], targets: (Target | null)[], sheet: Sheet): OpsRow[] {
  const taken = new Set(sheet.rows.map((row) => row.id))
  let next = highestRowNumber(sheet.rows) + 1
  const nextId = () => {
    while (taken.has(`row-${next}`)) next += 1
    const id = `row-${next}`
    next += 1
    return id
  }

  return source.map((cells) => {
    const row: OpsRow = { id: nextId(), cells: {} }
    for (const column of sheet.columns) row.cells[column.key] = ""
    targets.forEach((target, i) => {
      const value = (cells[i] ?? "").trim()
      if (target === null || value === "") return
      if (target.kind === "column") row.cells[target.column.key] = normalizeCell(value, target.column.type)
      else if (target.kind === "date") row.scheduledDate = toWorkday(value)
      else row.durationHours = clampHours(Number(value))
    })
    return row
  })
}

function replaceWith(records: string[][]): Paste {
  return { mode: "replace", sheet: sheetFromRecords(records, PASTED_NAME) }
}

/**
 * Reads text copied from Excel or Google Sheets (tab-separated) and decides how it lands in the sheet.
 * Returns null when the text is not a table. Otherwise the rows are appended to the sheet when they
 * match its columns, or the table replaces the sheet so no pasted data is lost.
 */
export function parsePaste(text: string, sheet: Sheet): Paste | null {
  const rows = splitRecords(text, "\t", true).filter((r) => r.some((cell) => cell.trim() !== ""))
  if (!rows.some((r) => r.length > 1)) return null

  const width = usedWidth(rows)
  const grid = rows.map((r) => Array.from({ length: width }, (_, i) => (r[i] ?? "").trim()))
  const [head = [], ...body] = grid

  const targets = mapHeader(head, body, sheet.columns)
  const nonblank = head.filter((v) => v !== "").length
  const recognized = targets.filter((t) => t !== null).length
  // Pasted data in a column with no target would be dropped by an append, so it replaces instead.
  const lost = targets.some((t, i) => t === null && grid.some((row) => row[i] !== ""))

  if (recognized >= 2 && recognized * 2 >= nonblank) {
    return lost ? replaceWith(grid) : { mode: "append", rows: toRows(body, targets, sheet) }
  }

  // A single row with no column match is treated as data, as is a first row that looks like values.
  if (grid.length === 1 || looksLikeData(head)) {
    if (width <= sheet.columns.length) {
      const positional = sheet.columns.slice(0, width).map((column): Target => ({ kind: "column", column }))
      return { mode: "append", rows: toRows(grid, positional, sheet) }
    }
    const labels = Array.from({ length: width }, (_, i) => `Column ${i + 1}`)
    return replaceWith([labels, ...grid])
  }

  return replaceWith(grid)
}
