import type { ColumnType, OpsColumn, OpsRow, Sheet } from "../types/workspace"
import { clampHours, isIsoDate, MAX_HOURS, toWorkday } from "./schedule"

/** Header labels for the schedule fields. They are columns in the CSV, not grid columns. */
const SCHEDULE_DATE_LABEL = "Scheduled Date"
const DURATION_LABEL = "Duration (hours)"

const MAX_TEXT_SAMPLE = 48
const MIN_WIDTH = 90
const MAX_WIDTH = 340
const MAX_NUMERIC_DIGITS = 15

/* ---------- RFC 4180 record splitting ---------- */

function splitRecords(text: string): string[][] {
  const records: string[][] = []
  let record: string[] = []
  let field = ""
  let inQuotes = false
  let i = 0

  while (i < text.length) {
    const ch = text[i]!
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i += 2
        } else {
          inQuotes = false
          i += 1
        }
      } else {
        field += ch
        i += 1
      }
      continue
    }
    if (ch === '"') {
      inQuotes = true
      i += 1
    } else if (ch === ",") {
      record.push(field)
      field = ""
      i += 1
    } else if (ch === "\r" || ch === "\n") {
      record.push(field)
      records.push(record)
      record = []
      field = ""
      i += ch === "\r" && text[i + 1] === "\n" ? 2 : 1
    } else {
      field += ch
      i += 1
    }
  }

  if (inQuotes) {
    throw new Error(
      'The file ends inside a quoted value, so a closing " is missing. Check the last quoted cell.',
    )
  }
  if (field !== "" || record.length > 0) {
    record.push(field)
    records.push(record)
  }
  return records
}

function isBlankRecord(record: string[]): boolean {
  return record.length === 1 && record[0]!.trim() === ""
}

/* ---------- Keys and labels ---------- */

function slugify(label: string): string {
  return label
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
}

function uniqueKey(base: string, used: Set<string>): string {
  let candidate = base === "__proto__" ? "proto" : base
  let n = 2
  while (used.has(candidate)) {
    candidate = `${base}_${n}`
    n += 1
  }
  used.add(candidate)
  return candidate
}

/* ---------- Value inference ---------- */

/** "true"/"yes" -> "true", "false"/"no" -> "false", anything else -> null. */
function normalizeBool(value: string): "true" | "false" | null {
  const v = value.toLowerCase()
  if (v === "true" || v === "yes") return "true"
  if (v === "false" || v === "no") return "false"
  return null
}

interface Numeric {
  /** Stored form: optional "-" then digits and an optional decimal point. No $ or commas. */
  canonical: string
  /** Digits and decimal point, without sign. */
  body: string
}

/** Accepts "1234", "-1,234.50", "$1,234.50", "$-5", "(1,234.50)" (negative). */
function parseNumeric(raw: string): Numeric | null {
  let s = raw.trim().replace(/\s+/g, "").replace(/\$/g, "").replace(/,/g, "")
  let negative = false
  if (s.startsWith("(") && s.endsWith(")")) {
    negative = true
    s = s.slice(1, -1)
  }
  if (s.startsWith("-")) {
    negative = !negative
    s = s.slice(1)
  } else if (s.startsWith("+")) {
    s = s.slice(1)
  }
  if (!/^(\d+(\.\d*)?|\.\d+)$/.test(s)) return null
  return { canonical: (negative ? "-" : "") + s, body: s }
}

function looksLikeIdHeader(tokens: string[]): boolean {
  return tokens.some(
    (t) => t === "id" || t === "ids" || t.startsWith("zip") || t.startsWith("phone"),
  )
}

interface AnalyzedColumn {
  type: ColumnType
  values: string[]
}

function analyzeColumn(label: string, raw: string[]): AnalyzedColumn {
  const tokens = label.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
  const joined = tokens.join("")
  const nonEmpty = raw.filter((v) => v !== "")

  if (nonEmpty.length === 0) {
    return { type: joined.includes("flag") ? "boolean" : "text", values: raw }
  }

  if (nonEmpty.every((v) => normalizeBool(v) !== null)) {
    return {
      type: "boolean",
      values: raw.map((v) => (v === "" ? "" : (normalizeBool(v) as string))),
    }
  }

  if (looksLikeIdHeader(tokens)) return { type: "text", values: raw }

  const numerics = raw.map((v) => (v === "" ? null : parseNumeric(v)))
  const allNumeric = raw.every((_, i) => raw[i] === "" || numerics[i] !== null)
  if (!allNumeric) return { type: "text", values: raw }

  const bodies = numerics.filter((n): n is Numeric => n !== null).map((n) => n.body)
  const hasLeadingZero = bodies.some((b) => /^0\d/.test(b))
  const hasLongId = bodies.some((b) => b.replace(/\./g, "").length > MAX_NUMERIC_DIGITS)
  if (hasLeadingZero || hasLongId) return { type: "text", values: raw }

  const hasDollar = nonEmpty.some((v) => v.includes("$"))
  const amountHeader = /amount|price|total|balance|cost/.test(joined)
  const type: ColumnType = hasDollar || amountHeader ? "currency" : "number"

  return {
    type,
    values: raw.map((v, i) => (numerics[i] ? numerics[i]!.canonical : v)),
  }
}

function estimateWidth(label: string, values: string[]): number {
  let longest = 0
  for (const v of values) {
    if (v.length > longest) longest = v.length
    if (longest >= MAX_TEXT_SAMPLE) break
  }
  // Empty columns are usually about to be filled in, so leave room for text.
  if (longest === 0 && !/flag/i.test(label)) return 220
  const chars = Math.max(label.length * 0.9, Math.min(longest, MAX_TEXT_SAMPLE) * 0.85)
  return Math.round(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, chars * 8 + 32)))
}

/* ---------- Schedule columns ---------- */

/** "8", "2.5", ".5": a plain positive number no greater than the grid's maximum. */
function isScheduleHours(value: string): boolean {
  if (!/^(\d+\.?\d*|\.\d+)$/.test(value)) return false
  const n = Number(value)
  return n > 0 && n <= MAX_HOURS
}

interface ScheduleColumns {
  date?: number
  hours?: number
}

/**
 * Finds the header that carries each schedule field. Among headers with the
 * label, the last one whose non-empty values are all valid wins. Any others
 * stay ordinary columns.
 */
function findScheduleColumns(labels: string[], body: string[][]): ScheduleColumns {
  const pick = (label: string, valid: (value: string) => boolean): number | undefined => {
    let found: number | undefined
    labels.forEach((header, i) => {
      if (header.trim().toLowerCase() !== label.toLowerCase()) return
      const values = body.map((r) => (r[i] ?? "").trim()).filter((v) => v !== "")
      if (values.every(valid)) found = i
    })
    return found
  }
  const schedule: ScheduleColumns = {
    date: pick(SCHEDULE_DATE_LABEL, isIsoDate),
    hours: pick(DURATION_LABEL, isScheduleHours),
  }
  // A sheet made only of schedule columns keeps them as ordinary columns.
  const scheduled = [schedule.date, schedule.hours].filter((i) => i !== undefined).length
  return scheduled === labels.length ? {} : schedule
}

/* ---------- Public API ---------- */

/**
 * Parses CSV text (RFC 4180) into a Sheet. Throws Error with a readable message
 * for an empty file, a missing header, or an unterminated quoted field.
 * "Scheduled Date" and "Duration (hours)" columns with valid values become the
 * row's schedule fields rather than grid columns.
 */
export function parseCsv(text: string, name = "Untitled"): Sheet {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  if (source.trim() === "") {
    throw new Error("The file is empty. Choose a CSV file with a header row.")
  }

  const records = splitRecords(source).filter((r) => !isBlankRecord(r))
  const header = records[0]
  if (!header) {
    throw new Error("No header row found. The first non-blank line should contain column names.")
  }
  const body = records.slice(1)

  const width = body.reduce((max, r) => Math.max(max, r.length), header.length)
  const labels: string[] = []
  const keys: string[] = []
  const used = new Set<string>()
  for (let i = 0; i < width; i++) {
    const label = (header[i] ?? "").trim() || `Column ${i + 1}`
    labels.push(label)
    keys.push(uniqueKey(slugify(label) || `column_${i + 1}`, used))
  }

  const analyzed = labels.map((label, i) =>
    analyzeColumn(
      label,
      body.map((r) => (r[i] ?? "").trim()),
    ),
  )

  const schedule = findScheduleColumns(labels, body)
  const scheduleIndexes = new Set([schedule.date, schedule.hours])

  const columns: OpsColumn[] = labels.flatMap((label, i) => {
    if (scheduleIndexes.has(i)) return []
    const column = analyzed[i]!
    return [
      {
        key: keys[i]!,
        label,
        type: column.type,
        width: estimateWidth(label, column.values),
      },
    ]
  })

  const rows: OpsRow[] = body.map((r, j) => {
    const cells: Record<string, string> = {}
    keys.forEach((key, i) => {
      if (scheduleIndexes.has(i)) return
      cells[key] = analyzed[i]!.values[j] ?? ""
    })
    const row: OpsRow = { id: `row-${j + 1}`, cells }
    const date = schedule.date === undefined ? "" : (r[schedule.date] ?? "").trim()
    if (date !== "") row.scheduledDate = toWorkday(date)
    const hours = schedule.hours === undefined ? "" : (r[schedule.hours] ?? "").trim()
    if (hours !== "") row.durationHours = clampHours(Number(hours))
    return row
  })

  return { name, columns, rows }
}

function escapeField(value: string): string {
  const needsQuotes = /[",\r\n]/.test(value) || value !== value.trim()
  return needsQuotes ? `"${value.replace(/"/g, '""')}"` : value
}

/**
 * Serializes a Sheet to CSV: label headers, CRLF line endings, formula-injection safe text.
 * The schedule fields go at the end, as two columns, only when some row has one set.
 */
export function sheetToCsv(sheet: Sheet): string {
  const hasSchedule = sheet.rows.some((row) => !!row.scheduledDate || row.durationHours !== undefined)
  const scheduleColumns = hasSchedule
    ? [
        { label: SCHEDULE_DATE_LABEL, value: (row: OpsRow) => row.scheduledDate ?? "" },
        {
          label: DURATION_LABEL,
          value: (row: OpsRow) => (row.durationHours === undefined ? "" : String(row.durationHours)),
        },
      ]
    : []

  const header = [...sheet.columns.map((c) => c.label), ...scheduleColumns.map((c) => c.label)]
  const lines: string[] = [header.map(escapeField).join(",")]
  for (const row of sheet.rows) {
    const cells = sheet.columns.map((col) => {
      let value = row.cells[col.key] ?? ""
      if (col.type === "text" && /^[=+\-@\t\r]/.test(value)) value = `'${value}`
      return escapeField(value)
    })
    const schedule = scheduleColumns.map((c) => escapeField(c.value(row)))
    lines.push([...cells, ...schedule].join(","))
  }
  return lines.join("\r\n") + "\r\n"
}

function fileNameFor(name: string): string {
  const cleaned = name
    .replace(/\.csv$/i, "")
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120)
  return cleaned || "opscanvas-export"
}

/** Downloads the sheet as "<sanitized name>.csv" via a Blob URL. */
export function downloadCsv(sheet: Sheet): void {
  const blob = new Blob(["\uFEFF" + sheetToCsv(sheet)], { type: "text/csv;charset=utf-8" })
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = `${fileNameFor(sheet.name)}.csv`
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}
