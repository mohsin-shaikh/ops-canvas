import type { AgentFillRequest, CellUpdate, OpsRow } from "./types.js"

/**
 * Turns a fill request into cell updates, one at a time as they are ready.
 * Implementations must stop when `signal` aborts (the client went away).
 */
export type Generate = (req: AgentFillRequest, signal: AbortSignal) => AsyncIterable<CellUpdate>

/** Resolves true after `ms`, or false early if the signal aborts first. */
export function sleep(ms: number, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve(false)
    const onAbort = () => {
      clearTimeout(timer)
      resolve(false)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort)
      resolve(true)
    }, ms)
    signal.addEventListener("abort", onAbort, { once: true })
  })
}

const DEFAULT_FLAG_THRESHOLD = 5000
const MOCK_DELAY_MS = 600

/** "Days Overdue" -> "daysoverdue". Used for loose key matching. */
function norm(key: string): string {
  return key.toLowerCase().replace(/[\s_-]/g, "")
}

function hasAny(key: string, needles: string[]): boolean {
  const n = norm(key)
  return needles.some((needle) => n.includes(needle))
}

/** Parses "$1,234.50", "(1,234.50)" (negative), "5k" is not a cell format. Returns null when not numeric. */
export function parseNumber(raw: unknown): number | null {
  if (typeof raw !== "string") return null
  let s = raw.trim().replace(/\$/g, "").replace(/,/g, "").replace(/\s/g, "")
  let negative = false
  if (s.startsWith("(") && s.endsWith(")")) {
    negative = true
    s = s.slice(1, -1)
  }
  if (!/^-?\d+(\.\d+)?$/.test(s) && !/^-?\.\d+$/.test(s)) return null
  const n = Number(s)
  if (!Number.isFinite(n)) return null
  return negative ? -Math.abs(n) : n
}

/** First numeric cell whose key looks like an amount column. */
function findAmount(row: OpsRow): number | null {
  for (const [key, value] of Object.entries(row.cells)) {
    if (!hasAny(key, ["amount", "total", "balance", "invoice"])) continue
    const n = parseNumber(value)
    if (n !== null) return n
  }
  return null
}

/** Days overdue from the first numeric cell whose key looks like it. */
function findOverdue(row: OpsRow): number | null {
  for (const [key, value] of Object.entries(row.cells)) {
    if (!hasAny(key, ["overdue", "days", "late"])) continue
    const n = parseNumber(value)
    if (n !== null) return n
  }
  return null
}

function findNotes(row: OpsRow): string {
  for (const [key, value] of Object.entries(row.cells)) {
    if (hasAny(key, ["note", "comment", "memo"]) && typeof value === "string") return value
  }
  return ""
}

/** Reads "over $5,000", "above 5k", "greater than 2500" from the prompt. Defaults to 5000. */
export function parseFlagThreshold(prompt: string): number {
  const m = /(?:over|above|greater than|more than|exceeding|>)\s*\$?\s*(\d[\d,]*(?:\.\d+)?)\s*(k)?\b/i.exec(prompt)
  if (!m || !m[1]) return DEFAULT_FLAG_THRESHOLD
  const base = Number(m[1].replace(/,/g, ""))
  if (!Number.isFinite(base)) return DEFAULT_FLAG_THRESHOLD
  return m[2] ? base * 1000 : base
}

function categorize(row: OpsRow): string {
  const overdue = findOverdue(row)
  const notes = findNotes(row)
  if (overdue === 0) return "Paid on time"
  if (/disput/i.test(notes)) return "Disputed"
  if (overdue !== null && overdue > 60) return "High risk"
  if (overdue !== null && overdue > 30) return "Late"
  return "Recently due"
}

function nextAction(row: OpsRow): string {
  const notes = findNotes(row)
  const overdue = findOverdue(row)
  const amount = findAmount(row)

  if (/declin/i.test(notes)) return "Ask the customer to update the card on file, then retry the charge this week."
  if (/plan/i.test(notes)) return "Offer a split payment plan and confirm the first installment date in writing."
  if (/promis|missed/i.test(notes)) return "Get a firm payment date in writing and check whether the last promised payment arrived."
  if (/disput/i.test(notes)) return "Review the disputed line items with the customer and send a corrected invoice or credit note."
  if (/resend|billing/i.test(notes)) return "Resend the invoice to the customer's billing contact and ask them to confirm receipt."
  if (/new .*contact|new ap/i.test(notes)) return "Confirm the new accounts payable contact and send the invoice to them directly."
  if (/voicemail|no reply|no response|not reply/i.test(notes)) return "Send a final email reminder and try the phone once more before escalating."
  if (overdue === 0) return "No action needed; keep the current payment schedule."
  if (overdue !== null && overdue > 60) {
    return amount !== null && amount > DEFAULT_FLAG_THRESHOLD
      ? "Escalate to the account owner and book a call with the decision maker within two business days."
      : "Escalate to the account owner and set a collection call within two business days."
  }
  if (overdue !== null && overdue > 30) {
    return amount !== null && amount > DEFAULT_FLAG_THRESHOLD
      ? "Call the decision maker to agree a payment date before the next billing cycle."
      : "Send a polite past-due reminder with the invoice attached and ask for a payment date."
  }
  return "Send a friendly reminder that the invoice is due and confirm receipt."
}

function flag(row: OpsRow, threshold: number): string {
  const amount = findAmount(row)
  if (amount === null) return "false"
  return amount > threshold ? "true" : "false"
}

/**
 * Deterministic stand-in for an LLM. Output order: row order, then column order.
 * Only target rows and target columns that exist in the data produce updates.
 */
export const mockGenerate: Generate = async function* (req, signal) {
  if (!(await sleep(MOCK_DELAY_MS, signal))) return

  const knownKeys = new Set<string>()
  for (const row of req.rows) for (const key of Object.keys(row.cells)) knownKeys.add(key)

  const columns = [...new Set(req.targetColumnKeys)].filter((key) => knownKeys.has(key))
  const targetRowIds = new Set(req.targetRowIds)
  const threshold = parseFlagThreshold(req.prompt)

  for (const row of req.rows) {
    if (!targetRowIds.has(row.id)) continue
    for (const columnKey of columns) {
      if (signal.aborted) return
      const n = norm(columnKey)
      let value: string | null = null
      if (n.includes("category")) value = categorize(row)
      else if (n.includes("follow") || n.includes("action")) value = nextAction(row)
      else if (n.includes("flag")) value = flag(row, threshold)
      else if ((row.cells[columnKey] ?? "").trim() === "") value = "Needs review"
      if (value !== null) yield { rowId: row.id, columnKey, value }
    }
  }
}
