import { describe, expect, it } from "vitest"
import { RequestError } from "./timeline.js"
import { mockGenerateTimeline, UNRECOGNIZED_COMMAND } from "./timeline-mock.js"
import type { AgentTimelineRequest, TimelineUpdate } from "./types.js"

// 2026-12-23 is a Wednesday. Thursday is 2026-12-24, Monday is 2026-12-28.
const WED = "2026-12-23"
const THU = "2026-12-24"
const MON = "2026-12-28"

/**
 * r1  Acme      Late          9000  45 days overdue  Wed  4h
 * r2  Beta      Recently due  1200  10 days overdue  Wed  4h
 * r3  Gamma     Late           300   0 days overdue  Wed  4h
 * r4  Delta     Recently due  7000   3 days overdue  Thu  2h
 * r5  Epsilon   Late           400  20 days overdue  Mon  0.5h
 */
const ROWS: AgentTimelineRequest["rows"] = [
  { id: "r1", cells: { customer: "Acme", category: "Late", amount: "9000", days_overdue: "45" }, scheduledDate: WED, durationHours: 4 },
  { id: "r2", cells: { customer: "Beta", category: "Recently due", amount: "1200", days_overdue: "10" }, scheduledDate: WED, durationHours: 4 },
  { id: "r3", cells: { customer: "Gamma", category: "Late", amount: "300", days_overdue: "0" }, scheduledDate: WED, durationHours: 4 },
  { id: "r4", cells: { customer: "Delta", category: "Recently due", amount: "7000", days_overdue: "3" }, scheduledDate: THU, durationHours: 2 },
  { id: "r5", cells: { customer: "Epsilon", category: "Late", amount: "400", days_overdue: "20" }, scheduledDate: MON, durationHours: 0.5 },
]

const COLUMNS = [
  { key: "customer", label: "Customer", type: "text" as const },
  { key: "category", label: "Category", type: "text" as const },
  { key: "amount", label: "Amount", type: "currency" as const },
  { key: "days_overdue", label: "Days Overdue", type: "number" as const },
]

function run(prompt: string, today = WED, targetRowIds = ROWS.map((r) => r.id)): Promise<TimelineUpdate[]> {
  const req: AgentTimelineRequest = { prompt, today, rows: ROWS, targetRowIds, columns: COLUMNS }
  return mockGenerateTimeline(req, new AbortController().signal)
}

const byRow = (updates: TimelineUpdate[]) => Object.fromEntries(updates.map(({ rowId, ...rest }) => [rowId, rest]))

describe("mockGenerateTimeline: the two example commands", () => {
  it("pushes overdue rows scheduled today to Thursday", async () => {
    expect(await run("Push all overdue follow-ups from today to Thursday")).toEqual([
      { rowId: "r1", scheduledDate: THU },
      { rowId: "r2", scheduledDate: THU },
    ])
  })

  it("shortens low-value rows to 1 hour without lengthening shorter ones", async () => {
    expect(await run("Shorten low-value tasks to 1 hour")).toEqual([
      { rowId: "r2", durationHours: 1 },
      { rowId: "r3", durationHours: 1 },
    ])
  })
})

describe("mockGenerateTimeline: targets and sources", () => {
  it("only touches target rows", async () => {
    expect(await run("Push all overdue follow-ups from today to Thursday", WED, ["r2"])).toEqual([
      { rowId: "r2", scheduledDate: THU },
    ])
  })

  it("resolves 'from today' against the request's today, not the server clock", async () => {
    // Today is Thursday, so "from today" matches r4 (scheduled Thursday, overdue).
    // "Thursday" then means the next one, a week later.
    expect(await run("Push all overdue follow-ups from today to Thursday", THU)).toEqual([
      { rowId: "r4", scheduledDate: "2026-12-31" },
    ])
    expect(await run("Push tasks from tomorrow to Monday", WED)).toEqual([{ rowId: "r4", scheduledDate: MON }])
  })

  it("uses next Thursday when the source day is also Thursday", async () => {
    const updates = await run("Push all from today to Thursday", THU)
    expect(updates).toEqual([{ rowId: "r4", scheduledDate: "2026-12-31" }])
  })

  it("reads 'Thursday' as today's date when the source is a different day", async () => {
    // Overdue rows r1, r2, r4, r5. r4 is already on Thursday, so only the others change.
    expect(await run("Push overdue tasks to Thursday")).toEqual([
      { rowId: "r1", scheduledDate: THU },
      { rowId: "r2", scheduledDate: THU },
      { rowId: "r5", scheduledDate: THU },
    ])
  })

  it("filters by a category named in the prompt", async () => {
    expect(await run("Shorten Late tasks to 2 hours")).toEqual([
      { rowId: "r1", durationHours: 2 },
      { rowId: "r3", durationHours: 2 },
    ])
  })
})

describe("mockGenerateTimeline: value filters", () => {
  it("'high-value' means amount over 5000", async () => {
    expect(await run("Move high-value invoices to next week")).toEqual([
      { rowId: "r1", scheduledDate: MON },
      { rowId: "r4", scheduledDate: MON },
    ])
  })

  it("'above 5k' is the same threshold", async () => {
    expect(await run("Push tasks above 5k to tomorrow")).toEqual([{ rowId: "r1", scheduledDate: THU }])
  })

  it("'over $X' sets the threshold, with commas allowed", async () => {
    expect(await run("Push invoices over $1,000 to Monday")).toEqual([
      { rowId: "r1", scheduledDate: MON },
      { rowId: "r2", scheduledDate: MON },
      { rowId: "r4", scheduledDate: MON },
    ])
  })

  it("'under $X' is amount <= X", async () => {
    expect(await run("Shorten tasks under $500 to 2 hours")).toEqual([{ rowId: "r3", durationHours: 2 }])
  })

  it("rows with no amount are not value-filtered in", async () => {
    const rows = ROWS.map((r) => ({ ...r, cells: { ...r.cells, amount: "" } }))
    const updates = await mockGenerateTimeline(
      { prompt: "Shorten low-value tasks to 1 hour", today: WED, rows, targetRowIds: ["r1"], columns: COLUMNS },
      new AbortController().signal,
    )
    expect(updates).toEqual([])
  })
})

describe("mockGenerateTimeline: actions", () => {
  it("moves a row by working days, skipping weekends", async () => {
    // Late rows: r1 and r3 on Wed, r5 on Mon. Two working days later: Fri and Wed.
    expect(await run("Delay Late invoices by 2 days")).toEqual([
      { rowId: "r1", scheduledDate: "2026-12-25" },
      { rowId: "r3", scheduledDate: "2026-12-25" },
      { rowId: "r5", scheduledDate: "2026-12-30" },
    ])
  })

  it("'by 1 week' is five working days", async () => {
    expect(await run("Push Recently due tasks by 1 week")).toEqual([
      { rowId: "r2", scheduledDate: "2026-12-30" },
      { rowId: "r4", scheduledDate: "2026-12-31" },
    ])
  })

  it("'to Monday' means the next Monday", async () => {
    expect(await run("Reschedule all tasks to Monday")).toEqual([
      { rowId: "r1", scheduledDate: MON },
      { rowId: "r2", scheduledDate: MON },
      { rowId: "r3", scheduledDate: MON },
      { rowId: "r4", scheduledDate: MON },
    ])
  })

  it("accepts an explicit YYYY-MM-DD date", async () => {
    expect(await run("Shift Late tasks to 2027-01-05")).toEqual([
      { rowId: "r1", scheduledDate: "2027-01-05" },
      { rowId: "r3", scheduledDate: "2027-01-05" },
      { rowId: "r5", scheduledDate: "2027-01-05" },
    ])
  })

  it("sets hours in minutes", async () => {
    expect(await run("Set every task to 90 minutes")).toEqual(
      ROWS.filter((r) => r.durationHours !== 1.5).map((r) => ({ rowId: r.id, durationHours: 1.5 })),
    )
  })

  it("extends and shortens by a number of hours", async () => {
    expect(byRow(await run("Extend all tasks by 2 hours"))).toEqual({
      r1: { durationHours: 6 },
      r2: { durationHours: 6 },
      r3: { durationHours: 6 },
      r4: { durationHours: 4 },
      r5: { durationHours: 2.5 },
    })
  })

  it("'extend to' never shortens a row", async () => {
    // Low-value rows: r2 and r3 are 4h already, so only r5 (0.5h) grows.
    expect(await run("Extend low-value tasks to 3 hours")).toEqual([{ rowId: "r5", durationHours: 3 }])
  })

  it("categorizes matching rows", async () => {
    expect(await run("Label low-value tasks as Follow up")).toEqual([
      { rowId: "r2", category: "Follow up" },
      { rowId: "r3", category: "Follow up" },
      { rowId: "r5", category: "Follow up" },
    ])
  })

  it("runs several actions in one command", async () => {
    expect(await run("Shorten Late tasks to 1 hour and categorize them as Escalate.")).toEqual([
      { rowId: "r1", durationHours: 1, category: "Escalate" },
      { rowId: "r3", durationHours: 1, category: "Escalate" },
      { rowId: "r5", category: "Escalate" },
    ])
  })
})

describe("mockGenerateTimeline: errors and abort", () => {
  it("rejects an unrecognized command with a RequestError that gives two examples", async () => {
    const err = await run("Make it pretty").then(
      () => null,
      (e: unknown) => e,
    )
    expect(err).toBeInstanceOf(RequestError)
    expect((err as Error).message).toBe(UNRECOGNIZED_COMMAND)
    expect((err as Error).message).toContain('"Push all overdue follow-ups from today to Thursday"')
    expect((err as Error).message).toContain('"Shorten low-value tasks to 1 hour"')
  })

  it("returns nothing when the signal is already aborted", async () => {
    const controller = new AbortController()
    controller.abort()
    const req: AgentTimelineRequest = { prompt: "Shorten low-value tasks to 1 hour", today: WED, rows: ROWS, targetRowIds: ["r1"] }
    expect(await mockGenerateTimeline(req, controller.signal)).toEqual([])
  })
})
