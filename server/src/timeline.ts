import { isIsoDate, toWorkday } from "./dates.js"
import { isRecord, isStringArray, parseColumns, parseRows } from "./validate.js"
import type { AgentTimelineRequest, OpsRow, TimelineUpdate } from "./types.js"

/** Turns a timeline command into updates. Output is cleaned by cleanTimelineUpdates before it is sent. */
export type GenerateTimeline = (req: AgentTimelineRequest, signal: AbortSignal) => Promise<TimelineUpdate[]>

/** An error whose message is safe to show the user as is. Sent with status 400. */
export class RequestError extends Error {}

export const MAX_TARGET_ROWS = 1000
export const MIN_HOURS = 0.5
export const MAX_HOURS = 40

/** Rounds to the nearest half hour and clamps to 0.5-40. */
export function clampHours(hours: number): number {
  return Math.min(MAX_HOURS, Math.max(MIN_HOURS, Math.round(hours * 2) / 2))
}

/** The lane column the timeline groups by: a category column, else an owner or assignee column. */
export function laneKeyOf(req: AgentTimelineRequest): string | undefined {
  const labels = new Map((req.columns ?? []).map((c) => [c.key, c.label]))
  const keys = new Set<string>([...labels.keys(), ...req.rows.flatMap((r) => Object.keys(r.cells))])
  for (const pattern of [/categor/i, /owner|assignee/i]) {
    for (const key of keys) {
      if (pattern.test(`${key} ${labels.get(key) ?? ""}`)) return key
    }
  }
  return undefined
}

function isPositiveNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v > 0
}

/** Returns the parsed request, or a readable error message. */
export function validateTimelineRequest(body: unknown): AgentTimelineRequest | string {
  if (!isRecord(body)) return "Body must be a JSON object."
  const { prompt, today, rows, targetRowIds, columns } = body

  if (typeof prompt !== "string" || prompt.trim() === "") return "prompt must be a non-empty string."
  if (!isIsoDate(today)) return "today must be a real date in YYYY-MM-DD format."

  const parsedRows = parseRows(rows)
  if (typeof parsedRows === "string") return parsedRows
  for (let i = 0; i < parsedRows.length; i++) {
    const raw = (rows as Record<string, unknown>[])[i]!
    if (!isIsoDate(raw.scheduledDate)) return `rows[${i}].scheduledDate must be a real date in YYYY-MM-DD format.`
    if (!isPositiveNumber(raw.durationHours)) return `rows[${i}].durationHours must be a positive number.`
  }

  if (!isStringArray(targetRowIds)) return "targetRowIds must be an array of strings."
  if (targetRowIds.length > MAX_TARGET_ROWS) {
    return `Too many target rows (${targetRowIds.length}). The limit is ${MAX_TARGET_ROWS}; select fewer rows.`
  }

  const parsedColumns = parseColumns(columns)
  if (typeof parsedColumns === "string") return parsedColumns

  return {
    prompt,
    today,
    rows: parsedRows as AgentTimelineRequest["rows"],
    targetRowIds,
    ...(parsedColumns ? { columns: parsedColumns } : {}),
  }
}

/** A positive number, or a numeric string, as hours on the 0.5 grid. Anything else is undefined. */
function toHours(v: unknown): number | undefined {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v
  if (!isPositiveNumber(n)) return undefined
  return clampHours(n)
}

/**
 * Makes generator output safe to apply: only target rows, one update per row,
 * real dates moved to working days, hours clamped, and no field that already
 * matches the row. Rows left with nothing to change are dropped.
 */
export function cleanTimelineUpdates(raw: unknown, req: AgentTimelineRequest): TimelineUpdate[] {
  if (!Array.isArray(raw)) return []
  const targets = new Set(req.targetRowIds)
  const rowsById = new Map<string, OpsRow & { scheduledDate: string; durationHours: number }>(
    req.rows.map((r) => [r.id, r]),
  )
  const lane = laneKeyOf(req)

  const merged = new Map<string, TimelineUpdate>()
  for (const item of raw) {
    if (!isRecord(item) || typeof item.rowId !== "string") continue
    if (!targets.has(item.rowId) || !rowsById.has(item.rowId)) continue
    const update: TimelineUpdate = merged.get(item.rowId) ?? { rowId: item.rowId }
    if (isIsoDate(item.scheduledDate)) update.scheduledDate = toWorkday(item.scheduledDate)
    const hours = toHours(item.durationHours)
    if (hours !== undefined) update.durationHours = hours
    if (typeof item.category === "string" && item.category.trim() !== "") {
      update.category = item.category.trim()
    }
    merged.set(item.rowId, update)
  }

  const result: TimelineUpdate[] = []
  for (const update of merged.values()) {
    const row = rowsById.get(update.rowId)!
    if (update.scheduledDate === row.scheduledDate) delete update.scheduledDate
    if (update.durationHours === row.durationHours) delete update.durationHours
    if (update.category !== undefined && update.category === (lane ? row.cells[lane] : undefined)) {
      delete update.category
    }
    if (Object.keys(update).length > 1) result.push(update)
  }
  return result
}
