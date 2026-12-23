import type { CellUpdate, OpsColumn, OpsRow, TimelineUpdate } from "../types/workspace"

/** Reserved change keys for the schedule fields. CSV column keys never contain "@". */
export const SCHEDULE_DATE = "@scheduledDate"
export const SCHEDULE_HOURS = "@durationHours"

export const HOURS_PER_DAY = 8
export const MIN_HOURS = 0.5
export const MAX_HOURS = 40
const DEFAULT_HOURS = 4

const DAY_MS = 86_400_000
const toMs = (iso: string) => Date.parse(`${iso}T00:00:00Z`)
const toIso = (ms: number) => new Date(ms).toISOString().slice(0, 10)

export function isIsoDate(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(toMs(value)) && toIso(toMs(value)) === value
}

export function localToday(now = new Date()) {
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

/** Saturday and Sunday move to the following Monday. */
export function toWorkday(iso: string) {
  const ms = toMs(iso)
  const day = new Date(ms).getUTCDay()
  return toIso(ms + (day === 6 ? 2 : day === 0 ? 1 : 0) * DAY_MS)
}

export function startOfWeek(iso: string) {
  const ms = toMs(iso)
  return toIso(ms - ((new Date(ms).getUTCDay() + 6) % 7) * DAY_MS)
}

/** Working days from a to b; both are snapped to working days first. */
export function workdaysBetween(a: string, b: string) {
  const index = (iso: string) => {
    const days = toMs(toWorkday(iso)) / DAY_MS + 3 // 1970-01-01 was a Thursday
    return Math.floor(days / 7) * 5 + (days % 7)
  }
  return index(b) - index(a)
}

export function addWorkdays(iso: string, count: number) {
  const start = toWorkday(iso)
  const monday = toMs(startOfWeek(start))
  const total = (toMs(start) - monday) / DAY_MS + count
  const week = Math.floor(total / 5)
  return toIso(monday + (week * 7 + (total - week * 5)) * DAY_MS)
}

export function clampHours(hours: number) {
  return Math.min(MAX_HOURS, Math.max(MIN_HOURS, Math.round(hours * 2) / 2))
}

/** The row's schedule, or a default that spreads rows over the next five working days. */
export function resolveSchedule(row: OpsRow, index: number, today: string) {
  return {
    scheduledDate: row.scheduledDate ?? addWorkdays(today, index % 5),
    durationHours: row.durationHours ?? DEFAULT_HOURS,
  }
}

const find = (columns: OpsColumn[], pattern: RegExp) => columns.find((c) => pattern.test(`${c.key} ${c.label}`))

/** The columns the timeline reads. Any of them can be missing in an uploaded sheet. */
export function timelineColumns(columns: OpsColumn[]) {
  const numeric = columns.filter((c) => c.type === "currency" || c.type === "number")
  return {
    customer: columns[0],
    lane: find(columns, /categor/i) ?? find(columns, /owner|assignee/i),
    amount: numeric.find((c) => c.type === "currency") ?? find(numeric, /amount|total|balance/i),
    overdue: find(numeric, /overdue|late/i),
    followUp: find(columns, /follow|action/i),
  }
}

/** Reads a change key off a row as a string; schedule fields come back as "" when unset. */
export function readValue(row: OpsRow, key: string) {
  if (key === SCHEDULE_DATE) return row.scheduledDate ?? ""
  if (key === SCHEDULE_HOURS) return row.durationHours === undefined ? "" : String(row.durationHours)
  return row.cells[key] ?? ""
}

function writeValue(row: OpsRow, key: string, value: string): OpsRow {
  if (key === SCHEDULE_DATE)
    return { ...row, scheduledDate: isIsoDate(value) ? toWorkday(value) : undefined }
  if (key === SCHEDULE_HOURS) {
    const hours = Number(value)
    return { ...row, durationHours: value && Number.isFinite(hours) ? clampHours(hours) : undefined }
  }
  return { ...row, cells: { ...row.cells, [key]: value } }
}

/** Applies cell and schedule updates in order. Untouched rows keep their identity. */
export function applyUpdates(rows: OpsRow[], updates: CellUpdate[]) {
  const byRow = Map.groupBy(updates, (update) => update.rowId)
  if (!byRow.size) return rows
  return rows.map((row) =>
    (byRow.get(row.id) ?? []).reduce((next, { columnKey, value }) => writeValue(next, columnKey, value), row)
  )
}

/** Splits an agent timeline update into cell-style updates, one per field. */
export function fromTimelineUpdate(update: TimelineUpdate, laneKey: string | undefined): CellUpdate[] {
  const { rowId, scheduledDate, durationHours, category } = update
  const result: CellUpdate[] = []
  if (scheduledDate !== undefined && isIsoDate(scheduledDate))
    result.push({ rowId, columnKey: SCHEDULE_DATE, value: toWorkday(scheduledDate) })
  if (durationHours !== undefined && Number.isFinite(durationHours) && durationHours > 0)
    result.push({ rowId, columnKey: SCHEDULE_HOURS, value: String(clampHours(durationHours)) })
  if (category !== undefined && laneKey) result.push({ rowId, columnKey: laneKey, value: category })
  return result
}
