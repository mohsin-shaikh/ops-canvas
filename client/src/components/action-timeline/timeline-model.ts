import {
  addWorkdays,
  clampHours,
  HOURS_PER_DAY,
  MAX_HOURS,
  readValue,
  resolveSchedule,
  SCHEDULE_DATE,
  SCHEDULE_HOURS,
  startOfWeek,
  timelineColumns,
  toWorkday,
  workdaysBetween,
} from "../../lib/schedule"
import type { CellUpdate, OpsColumn, OpsRow } from "../../types/workspace"

export const DAY_WIDTH = 240
export const BLOCK_HEIGHT = 44
export const SUBROW = BLOCK_HEIGHT + 4
export const LANE_PAD = 6
export const MIN_WIDTH = 24
const HIGH_VALUE = 5000

const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" })
const utc = (options: Intl.DateTimeFormatOptions) => {
  const format = new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "UTC" })
  return (iso: string) => format.format(new Date(`${iso}T00:00:00Z`)).replace(",", "")
}
export const dayLabel = utc({ weekday: "short", day: "numeric", month: "short" })
export const shortDayLabel = utc({ day: "numeric", month: "short" })

const toNumber = (value: string) => (value.trim() ? Number(value.replace(/[$,\s]/g, "")) : NaN)
export const formatAmount = (value: string) => {
  const number = toNumber(value)
  return Number.isFinite(number) ? usd.format(number) : value
}

export interface Block {
  id: string
  row: OpsRow
  date: string
  hours: number
  /** Working days from this week's Monday; negative before it. */
  day: number
  lane: number
  sub: number
  x: number
  y: number
  width: number
  customer: string
  amount: string
  late: number
  high: boolean
}

export interface Lane {
  value: string
  label: string
  top: number
  height: number
}

export interface Layout {
  origin: string
  today: number
  dayWidth: number
  minDay: number
  maxDay: number
  height: number
  lanes: Lane[]
  laneKey: string | undefined
  blocks: Block[]
  byId: Map<string, Block>
}

export function buildLayout(
  rows: OpsRow[],
  columns: OpsColumn[],
  today: string,
  zoom: number,
  /** Lane values as last shown. They keep their places, so a move never shuffles lanes. */
  order: string[] = []
): Layout {
  const roles = timelineColumns(columns)
  const laneKey = roles.lane?.key
  const dayWidth = DAY_WIDTH * zoom
  const workToday = toWorkday(today)
  const origin = startOfWeek(workToday)
  const todayDay = workdaysBetween(origin, workToday)

  const present = new Set(rows.map((row) => (laneKey ? (row.cells[laneKey] ?? "") : "")))
  const values = order.filter((value) => present.has(value))
  const indexes = new Map(values.map((value, i) => [value, i]))
  const blocks = rows.map((row, index): Block => {
    const schedule = resolveSchedule(row, index, today)
    const date = toWorkday(schedule.scheduledDate)
    const value = laneKey ? (row.cells[laneKey] ?? "") : ""
    let lane = indexes.get(value)
    if (lane === undefined) {
      indexes.set(value, (lane = values.length))
      values.push(value)
    }
    const day = workdaysBetween(origin, date)
    const late = roles.overdue ? toNumber(row.cells[roles.overdue.key] ?? "") : NaN
    const rawAmount = roles.amount ? (row.cells[roles.amount.key] ?? "") : ""
    return {
      id: row.id,
      row,
      date,
      hours: schedule.durationHours,
      day,
      lane,
      sub: 0,
      x: day * dayWidth,
      y: 0,
      width: Math.max(MIN_WIDTH, (schedule.durationHours / HOURS_PER_DAY) * dayWidth),
      customer: (roles.customer && row.cells[roles.customer.key]) || `Row ${index + 1}`,
      amount: formatAmount(rawAmount),
      late: late > 0 ? late : 0,
      high: toNumber(rawAmount) > HIGH_VALUE,
    }
  })

  // Greedy stacking by start, then sheet order (the sort is stable).
  const ends: number[][] = values.map(() => [])
  for (const block of [...blocks].sort((a, b) => a.day - b.day)) {
    const lane = ends[block.lane]!
    let sub = lane.findIndex((end) => end <= block.x + 0.01)
    if (sub < 0) sub = lane.length
    lane[sub] = block.x + block.width
    block.sub = sub
  }

  let top = 0
  const lanes = values.map((value, i): Lane => {
    const height = Math.max(1, ends[i]!.length) * SUBROW + LANE_PAD * 2 - 4
    const lane = { value, label: laneKey ? value || "Uncategorized" : "All items", top, height }
    top += height
    return lane
  })
  for (const block of blocks) block.y = lanes[block.lane]!.top + LANE_PAD + block.sub * SUBROW

  let first = todayDay
  let last = 0
  for (const block of blocks) {
    first = Math.min(first, block.day)
    last = Math.max(last, block.day + Math.ceil(block.hours / HOURS_PER_DAY))
  }
  return {
    origin,
    today: todayDay,
    dayWidth,
    minDay: Math.floor(first / 5) * 5,
    maxDay: Math.ceil(Math.max(todayDay + 21, last + 5) / 5) * 5,
    height: top,
    lanes,
    laneKey,
    blocks,
    byId: new Map(blocks.map((block) => [block.id, block])),
  }
}

export interface SchedulePatch {
  date?: string
  hours?: number
  lane?: string
}

/** Only the fields that differ from the block's resolved values. */
export function patchUpdates(block: Block, patch: SchedulePatch, laneKey: string | undefined): CellUpdate[] {
  const updates: CellUpdate[] = []
  const rowId = block.id
  if (patch.date !== undefined && patch.date !== block.date)
    updates.push({ rowId, columnKey: SCHEDULE_DATE, value: patch.date })
  if (patch.hours !== undefined && patch.hours !== block.hours)
    updates.push({ rowId, columnKey: SCHEDULE_HOURS, value: String(patch.hours) })
  if (laneKey && patch.lane !== undefined && patch.lane !== readValue(block.row, laneKey))
    updates.push({ rowId, columnKey: laneKey, value: patch.lane })
  return updates
}

/** What a pointer drag of `handle` means, from how far the box moved from the block. */
export function dragPatch(
  layout: Layout,
  block: Block,
  handle: "move" | "w" | "e",
  box: { x: number; width: number }
): SchedulePatch {
  const dayWidth = layout.dayWidth
  const date = (day: number) => addWorkdays(layout.origin, day)
  if (handle === "e") {
    const hours = clampHours(block.hours + ((box.width - block.width) / dayWidth) * HOURS_PER_DAY)
    return { hours }
  }
  let day = block.day + Math.round((box.x - block.x) / dayWidth)
  if (handle === "move") return { date: date(day) }
  const end = block.day + block.hours / HOURS_PER_DAY
  day = Math.min(day, Math.ceil(end) - 1)
  day = Math.max(day, Math.ceil(end - MAX_HOURS / HOURS_PER_DAY))
  if (day === block.day) return {}
  return { date: date(day), hours: clampHours((end - day) * HOURS_PER_DAY) }
}

export function describe(block: Block, layout: Layout) {
  const lane = layout.laneKey ? `, ${layout.lanes[block.lane]!.label}` : ""
  return [
    block.customer,
    block.amount,
    `${block.hours} ${block.hours === 1 ? "hour" : "hours"}`,
    `${dayLabel(block.date)}${lane}`,
    block.late ? `${block.late} days late` : "",
    block.high ? "high value" : "",
  ]
    .filter(Boolean)
    .join(", ")
}
