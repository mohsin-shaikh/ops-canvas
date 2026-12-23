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

/** The first cell whose key contains one of the needles, or "". */
function findCell(row: OpsRow, needles: string[]): string {
  for (const [key, value] of Object.entries(row.cells)) {
    if (hasAny(key, needles)) return value
  }
  return ""
}

const TIER_1 = /\b(owner|founder|ceo|cfo|coo|cto|president|vp|director|chief)\b/i
const TIER_2 = /\b(manager|mgr|head|lead)\b/i

/** Seniority from the raw title: Tier 1 for owners and executives, Tier 2 for managers and leads, else Tier 3. */
export function leadTier(row: OpsRow): string {
  const title = findCell(row, ["title"])
  if (TIER_1.test(title)) return "Tier 1"
  if (TIER_2.test(title)) return "Tier 2"
  return "Tier 3"
}

// "not working", "doesn't work": counted as negative, and not as positive words.
const NEGATED_POSITIVE =
  /\b(?:not|never|no|isn't|doesn't|don't|can't|cannot|won't|wasn't)\s+(?:\w+\s+)?(?:good|great|helpful|useful|easy|fast|working|work|works|nice|happy|satisfied|responsive|clear)\b/gi
const NEGATIVE_WORDS =
  /\b(bad|terrible|hate|broken|bug|crash\w*|slow|frustrat\w*|angry|useless|worst|cancel\w*|disappoint\w*|annoy\w*|confus\w*|missing|error|fail\w*|expensive|wrong|horrible|dropped|nobody|twice|can't|cuts? off|unless)\b/gi
const POSITIVE_WORDS =
  /\b(love|great|good|awesome|excellent|happy|helpful|easy|fast|amazing|nice|thanks|thank|perfect|useful|smooth|satisfied|saved)\b/gi

/** Positive, Negative or Neutral, from the feedback text. */
export function feelingOf(feedback: string): "Positive" | "Neutral" | "Negative" {
  const negated = feedback.match(NEGATED_POSITIVE)?.length ?? 0
  const rest = feedback.replace(NEGATED_POSITIVE, " ").replace(/would be nice/gi, " ")
  const negative = negated + (rest.match(NEGATIVE_WORDS)?.length ?? 0)
  const positive = rest.match(POSITIVE_WORDS)?.length ?? 0
  if (negative > positive) return "Negative"
  if (positive > negative) return "Positive"
  return "Neutral"
}

const SEVERE_WORDS = /\b(crash\w*|broken|outage|down|data loss|lost|double[- ]charged|charged twice|refund|urgent|blocked|security)\b/i
const ENTERPRISE_PLAN = /enterprise|business|premium|team|scale/i

/** High for severe feedback or a negative one on a larger plan; Medium for a negative one on a smaller plan. */
export function priorityOf(row: OpsRow): string {
  const feedback = findCell(row, ["feedback"])
  let score = 0
  if (SEVERE_WORDS.test(feedback)) score += 2
  else if (feelingOf(feedback) === "Negative") score += 1
  if (ENTERPRISE_PLAN.test(findCell(row, ["plan"]))) score += 1
  if (score >= 2) return "High"
  return score === 1 ? "Medium" : "Low"
}

function supportStep(feedback: string): string {
  if (/\b(?:bugs?|broken|crash\w*|errors?|fail\w*|not loading|dropped|cuts? off)\b/i.test(feedback)) {
    return "Reproduce the issue, open a bug ticket with steps and a screenshot, then reply to the customer with the ticket."
  }
  if (/\b(?:slow|lag\w*|performance|timeouts?)\b/i.test(feedback)) {
    return "Check performance on the customer's account and reply with what you found and when it will be fixed."
  }
  if (/\b(?:pric\w*|expensive|costs?|billing|charged|refund\w*)\b/i.test(feedback)) {
    return "Review the billing history with the customer and confirm any fix or credit in writing."
  }
  if (/\bcancel/i.test(feedback)) {
    return "Call the customer this week, ask what would keep them, and confirm the answer in writing."
  }
  if (/confus|unclear|hard to|don't understand|how do|how to|not sure|explain|can't tell/i.test(feedback)) {
    return "Send a short how-to guide and offer a 15-minute walkthrough."
  }
  if (/missing|feature|wish|would be nice|please add|can you add|we want|request/i.test(feedback)) {
    return "Log the request in their own words and tell the customer where it is tracked."
  }
  if (feelingOf(feedback) === "Positive") {
    return "Thank the customer and ask whether they would share a short review or refer a colleague."
  }
  return "Reply within one business day and confirm the next step with the customer."
}

function outreachStep(tier: string): string {
  if (tier === "Tier 1") return "Book a 20-minute call with the decision maker this week."
  if (tier === "Tier 2") return "Send a short, personal email and offer a demo next week."
  return "Add this lead to a nurture sequence and check back in 30 days."
}

/** Support steps for rows with feedback. Outreach by tier for leads. */
export function nextStepOf(row: OpsRow): string {
  const feedback = findCell(row, ["feedback"]).trim()
  if (feedback !== "") return supportStep(feedback)
  const title = findCell(row, ["title"]).trim()
  const source = findCell(row, ["source"]).trim()
  if (title !== "" || source !== "") return outreachStep(leadTier(row))
  return "Review the record and confirm the next step with the owner."
}

/** The row's own non-empty cells, as "key: value" pairs. Never adds facts that aren't in the row. */
export function summaryOf(row: OpsRow, targetKey: string): string {
  const parts = Object.entries(row.cells)
    .filter(([key, value]) => key !== targetKey && value.trim() !== "")
    .slice(0, 3)
    .map(([key, value]) => `${key.replace(/[_-]+/g, " ").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase()}: ${value.trim().slice(0, 60)}`)
  if (parts.length === 0) return "No details recorded."
  return `${parts.join("; ")}.`.slice(0, 200)
}

/**
 * Deterministic stand-in for an LLM. Output order: row order, then column order.
 * Only target rows and target columns that exist in the data produce updates.
 */
export const mockGenerate: Generate = async function* (req, signal) {
  if (!(await sleep(MOCK_DELAY_MS, signal))) return

  const knownKeys = new Set<string>()
  for (const row of req.rows) for (const key of Object.keys(row.cells)) knownKeys.add(key)
  // A column that was just added has no cells yet.
  for (const column of req.columns ?? []) knownKeys.add(column.key)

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
      else if (n.includes("tier")) value = leadTier(row)
      else if (n.includes("feeling")) value = feelingOf(findCell(row, ["feedback"]))
      else if (n.includes("priority")) value = priorityOf(row)
      else if (n.includes("nextstep")) value = nextStepOf(row)
      else if (n.includes("summary")) value = summaryOf(row, columnKey)
      else if ((row.cells[columnKey] ?? "").trim() === "") value = "Needs review"
      if (value !== null) yield { rowId: row.id, columnKey, value }
    }
  }
}
