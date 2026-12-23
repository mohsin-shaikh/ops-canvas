/** Calendar helpers on YYYY-MM-DD strings. All arithmetic is in UTC, so the server's time zone does not matter. */

const DAY_MS = 86_400_000

export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const

const toMs = (iso: string) => Date.parse(`${iso}T00:00:00Z`)
const toIso = (ms: number) => new Date(ms).toISOString().slice(0, 10)

/** True only for a real calendar date in YYYY-MM-DD form (2026-02-30 is rejected). */
export function isIsoDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const ms = toMs(value)
  return Number.isFinite(ms) && toIso(ms) === value
}

/** 0 = Sunday ... 6 = Saturday. */
export function weekdayOf(iso: string): number {
  return new Date(toMs(iso)).getUTCDay()
}

export function isWeekend(iso: string): boolean {
  const day = weekdayOf(iso)
  return day === 0 || day === 6
}

export function addDays(iso: string, days: number): string {
  return toIso(toMs(iso) + days * DAY_MS)
}

/** Saturday and Sunday move to the following Monday. */
export function toWorkday(iso: string): string {
  const day = weekdayOf(iso)
  return addDays(iso, day === 6 ? 2 : day === 0 ? 1 : 0)
}

/** Adds Monday-to-Friday working days. Negative counts go backwards. Starts from toWorkday(iso). */
export function addWorkdays(iso: string, count: number): string {
  const step = count < 0 ? -1 : 1
  let date = toWorkday(iso)
  let left = Math.abs(count)
  while (left > 0) {
    date = addDays(date, step)
    if (!isWeekend(date)) left -= 1
  }
  return date
}

/** The first date on or after `from` that falls on `weekday`. With skipToday, a match on `from` itself means a week later. */
export function nextWeekday(from: string, weekday: number, skipToday = false): string {
  let diff = (weekday - weekdayOf(from) + 7) % 7
  if (diff === 0 && skipToday) diff = 7
  return addDays(from, diff)
}

/** Monday of the week after the one containing `from`. */
export function startOfNextWeek(from: string): string {
  const mondayOffset = (weekdayOf(from) + 6) % 7
  return addDays(from, 7 - mondayOffset)
}

/** The next `count` Monday-to-Friday dates on or after `from`. */
export function workingDaysFrom(from: string, count: number): string[] {
  const days: string[] = []
  for (let date = from; days.length < count; date = addDays(date, 1)) {
    if (!isWeekend(date)) days.push(date)
  }
  return days
}
