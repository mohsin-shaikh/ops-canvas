import { addDays, addWorkdays, isIsoDate, nextWeekday, startOfNextWeek, toWorkday, WEEKDAYS } from "./dates.js"
import { parseNumber, sleep } from "./generate.js"
import { RequestError, laneKeyOf, type GenerateTimeline } from "./timeline.js"
import type { AgentTimelineRequest, OpsRow, TimelineUpdate } from "./types.js"

const MOCK_DELAY_MS = 500
const DEFAULT_AMOUNT_LIMIT = 5000
const DAY_NAMES = WEEKDAYS.map((d) => d.toLowerCase())
const DAY_PATTERN = DAY_NAMES.join("|")
const HOUR_UNIT = "(hours?|hrs?|h|minutes?|mins?)"

export const UNRECOGNIZED_COMMAND =
  'I didn\'t understand that schedule command. Try "Push all overdue follow-ups from today to Thursday" or "Shorten low-value tasks to 1 hour".'

// Each pattern stops at a period, so one clause is read at a time.
const SOURCE = new RegExp(`\\bfrom\\s+(today|tomorrow|${DAY_PATTERN})\\b`, "i")
const MOVE_TO = new RegExp(
  `\\b(?:push|move|reschedule|shift)\\b[^.]*?\\bto\\s+(next week|today|tomorrow|${DAY_PATTERN}|\\d{4}-\\d{2}-\\d{2})\\b`,
  "i",
)
const MOVE_BY = /\b(?:push|delay|move)\b[^.]*?\bby\s+(\d+)\s*(days?|weeks?)\b/i
const SET_HOURS = new RegExp(`\\b(shorten|extend|set|make)\\b[^.]*?\\bto\\s+(\\d+(?:\\.\\d+)?)\\s*${HOUR_UNIT}\\b`, "i")
const HOURS_BY = new RegExp(`\\b(shorten|extend)\\b[^.]*?\\bby\\s+(\\d+(?:\\.\\d+)?)\\s*${HOUR_UNIT}\\b`, "i")
const CATEGORY = /\b(?:categorize|label)\b[^.]*?\bas\s+(.+)$/i

const HIGH_VALUE = /\bhigh[- ]value\b|\b(?:over|above|greater than|more than)\s*\$?\s*\d/i
const LOW_VALUE = /\blow[- ]value\b|\b(?:under|below|less than)\s*\$?\s*\d/i
const OVERDUE = /\boverdue\b/i
const THRESHOLD = /\b(?:over|above|greater than|more than|under|below|less than)\s*\$?\s*(\d[\d,]*(?:\.\d+)?)\s*(k)?\b/i

/** "Days Overdue" -> "daysoverdue". Keys are matched loosely. */
const normKey = (key: string) => key.toLowerCase().replace(/[\s_-]/g, "")

/** First numeric cell whose key matches the pattern. */
function numericCell(row: OpsRow, pattern: RegExp): number | null {
  for (const [key, value] of Object.entries(row.cells)) {
    if (!pattern.test(normKey(key))) continue
    const n = parseNumber(value)
    if (n !== null) return n
  }
  return null
}

/** "over $5,000", "above 5k" -> 5000 or 5000. Defaults to 5000. */
function amountLimit(prompt: string): number {
  const m = THRESHOLD.exec(prompt)
  if (!m || !m[1]) return DEFAULT_AMOUNT_LIMIT
  const base = Number(m[1].replace(/,/g, ""))
  if (!Number.isFinite(base)) return DEFAULT_AMOUNT_LIMIT
  return m[2] ? base * 1000 : base
}

/** Resolves a day word against the request's today. A weekday that lands on `sameAs` means the next one. */
function resolveDay(token: string, today: string, sameAs?: string): string {
  if (token === "today") return today
  if (token === "tomorrow") return addDays(today, 1)
  if (token === "next week") return startOfNextWeek(today)
  if (isIsoDate(token)) return token
  const date = nextWeekday(today, DAY_NAMES.indexOf(token))
  return date === sameAs ? addDays(date, 7) : date
}

/** Hours from "1 hour", "30 minutes", "2.5h". */
function hoursFrom(amount: string, unit: string): number {
  const n = Number(amount)
  return unit.toLowerCase().startsWith("m") ? n / 60 : n
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
}

/**
 * Deterministic stand-in for the LLM timeline generator. Reads a small set of
 * command phrasings (see UNRECOGNIZED_COMMAND). Dates come from req.today only.
 */
export const mockGenerateTimeline: GenerateTimeline = async (req, signal) => {
  if (!(await sleep(MOCK_DELAY_MS, signal))) return []
  const { prompt, today } = req

  const source = SOURCE.exec(prompt)
  const sourceDate = source ? toWorkday(resolveDay(source[1]!.toLowerCase(), today)) : undefined

  const moveTo = MOVE_TO.exec(prompt)
  const moveBy = MOVE_BY.exec(prompt)
  const setHours = SET_HOURS.exec(prompt)
  const hoursBy = HOURS_BY.exec(prompt)
  const category = CATEGORY.exec(prompt)
  if (!moveTo && !moveBy && !setHours && !hoursBy && !category) throw new RequestError(UNRECOGNIZED_COMMAND)

  const moveTarget = moveTo ? resolveDay(moveTo[1]!.toLowerCase(), today, sourceDate) : undefined

  // Row filters. Each one that the prompt mentions must hold.
  const targets = new Set(req.targetRowIds)
  const lane = laneKeyOf(req)
  const mentionedLanes = lane ? mentionedLaneValues(req.rows, lane, prompt) : []
  const wantOverdue = OVERDUE.test(prompt)
  const wantHigh = HIGH_VALUE.test(prompt)
  const wantLow = LOW_VALUE.test(prompt)
  const limit = amountLimit(prompt)

  const selected = req.rows.filter((row) => {
    if (!targets.has(row.id)) return false
    if (sourceDate !== undefined && row.scheduledDate !== sourceDate) return false
    if (wantOverdue && !((numericCell(row, /overdue|late|days/) ?? 0) > 0)) return false
    if (wantHigh || wantLow) {
      const amount = numericCell(row, /amount|total|balance/)
      if (amount === null) return false
      if (wantHigh && !(amount > limit)) return false
      if (wantLow && !(amount <= limit)) return false
    }
    if (mentionedLanes.length > 0 && !mentionedLanes.includes(row.cells[lane!] ?? "")) return false
    return true
  })

  // Actions run in prompt order on each selected row.
  const categoryName = category?.[1]?.trim().replace(/[.!]+$/, "").slice(0, 60)
  const updates: TimelineUpdate[] = []
  for (const row of selected) {
    let scheduledDate = row.scheduledDate
    let durationHours = row.durationHours
    let categoryValue: string | undefined

    if (moveTarget !== undefined) scheduledDate = moveTarget
    if (moveBy) {
      const days = Number(moveBy[1]) * (moveBy[2]!.toLowerCase().startsWith("week") ? 5 : 1)
      scheduledDate = addWorkdays(scheduledDate, days)
    }
    if (setHours) {
      const value = hoursFrom(setHours[2]!, setHours[3]!)
      const verb = setHours[1]!.toLowerCase()
      if (verb === "shorten") durationHours = Math.min(durationHours, value)
      else if (verb === "extend") durationHours = Math.max(durationHours, value)
      else durationHours = value
    }
    if (hoursBy) {
      const delta = hoursFrom(hoursBy[2]!, hoursBy[3]!)
      durationHours = hoursBy[1]!.toLowerCase() === "shorten" ? durationHours - delta : durationHours + delta
    }
    if (categoryName) categoryValue = categoryName

    const update: TimelineUpdate = { rowId: row.id }
    if (scheduledDate !== row.scheduledDate) update.scheduledDate = scheduledDate
    if (durationHours !== row.durationHours) update.durationHours = durationHours
    if (categoryValue !== undefined) update.category = categoryValue
    if (Object.keys(update).length > 1) updates.push(update)
  }
  return updates
}

/** Distinct lane values that the prompt names, e.g. "Disputed" in "Disputed invoices". */
function mentionedLaneValues(rows: AgentTimelineRequest["rows"], lane: string, prompt: string): string[] {
  const values = new Set(rows.map((row) => (row.cells[lane] ?? "").trim()).filter((v) => v !== ""))
  return [...values].filter((v) => new RegExp(`\\b${escapeRegExp(v)}\\b`, "i").test(prompt))
}
