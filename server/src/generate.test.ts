import { describe, expect, it, vi } from "vitest"
import { feelingOf, leadTier, mockGenerate, nextStepOf, priorityOf, summaryOf } from "./generate.js"
import type { AgentFillRequest, CellUpdate, OpsRow } from "./types.js"

describe("mockGenerate", () => {
  it("yields nothing and returns when the signal is already aborted", async () => {
    const controller = new AbortController()
    controller.abort()
    const req: AgentFillRequest = {
      prompt: "Flag large invoices",
      rows: [{ id: "r1", cells: { amount: "9000", flag: "" } }],
      targetRowIds: ["r1"],
      targetColumnKeys: ["flag"],
    }
    const updates: CellUpdate[] = []
    for await (const update of mockGenerate(req, controller.signal)) updates.push(update)
    expect(updates).toEqual([])
  })
})

describe("mockGenerate: demo template columns", () => {
  it("fills a column that no row has a cell for yet", async () => {
    const req: AgentFillRequest = {
      prompt: "Summarize",
      rows: [{ id: "r1", cells: { customer: "Acme" } }],
      targetRowIds: ["r1"],
      targetColumnKeys: ["summary"],
      columns: [{ key: "summary", label: "Summary", type: "text" }],
    }
    const out: CellUpdate[] = []
    for await (const update of mockGenerate(req, new AbortController().signal)) out.push(update)
    expect(out).toEqual([{ rowId: "r1", columnKey: "summary", value: "customer: Acme." }])
  })

  it("fills tiers from the raw title's seniority", () => {
    expect(leadTier(row({ raw_title: "Founder & CEO" }))).toBe("Tier 1")
    expect(leadTier(row({ raw_title: "VP of Sales" }))).toBe("Tier 1")
    expect(leadTier(row({ raw_title: "Head of Marketing" }))).toBe("Tier 2")
    expect(leadTier(row({ raw_title: "Marketing Manager" }))).toBe("Tier 2")
    expect(leadTier(row({ raw_title: "Analyst" }))).toBe("Tier 3")
    expect(leadTier(row({}))).toBe("Tier 3")
  })

  it("reads feeling from the feedback, and not a negated positive as positive", () => {
    expect(feelingOf("Love it, support is great")).toBe("Positive")
    expect(feelingOf("It's not working and it is slow")).toBe("Negative")
    expect(feelingOf("Export doesn't work for me")).toBe("Negative")
    expect(feelingOf("Not great, but I'm not sure")).toBe("Negative")
    expect(feelingOf("Works fine I guess")).toBe("Neutral")
    expect(feelingOf("")).toBe("Neutral")
  })

  it("sets priority from severity and plan", () => {
    expect(priorityOf(row({ feedback: "The app crashed and charged me twice", plan: "Starter" }))).toBe("High")
    expect(priorityOf(row({ feedback: "Slow reports", plan: "Enterprise" }))).toBe("High")
    expect(priorityOf(row({ feedback: "Slow reports", plan: "Starter" }))).toBe("Medium")
    expect(priorityOf(row({ feedback: "Love it", plan: "Starter" }))).toBe("Low")
    expect(priorityOf(row({ feedback: "", plan: "" }))).toBe("Low")
  })

  it("gives a support step from the feedback, and outreach by tier for leads", () => {
    expect(nextStepOf(row({ feedback: "The import has a bug" }))).toMatch(/bug ticket/)
    expect(nextStepOf(row({ feedback: "Please add dark mode" }))).toMatch(/tell the customer where it is tracked/)
    expect(nextStepOf(row({ raw_title: "CEO", source: "Referral" }))).toBe("Book a 20-minute call with the decision maker this week.")
    expect(nextStepOf(row({ raw_title: "Analyst" }))).toBe("Add this lead to a nurture sequence and check back in 30 days.")
    expect(nextStepOf(row({ feedback: "Sync dropped three invoices" }))).toMatch(/bug ticket/)
    expect(nextStepOf(row({ feedback: "Great invoice reminders. Can you add a schedule?" }))).toMatch(/Log the request/)
    expect(feelingOf("We were charged twice and nobody replied")).toBe("Negative")
    expect(nextStepOf(row({}))).toBe("Review the record and confirm the next step with the owner.")
  })

  it("summarizes only the row's own cells", () => {
    expect(summaryOf(row({ customer: "Acme", days_overdue: "45", notes: "" }), "summary")).toBe(
      "customer: Acme; days overdue: 45.",
    )
    expect(summaryOf(row({}), "summary")).toBe("No details recorded.")
  })

  it("never leaves a new template column as Needs review", async () => {
    vi.useFakeTimers()
    try {
      const req: AgentFillRequest = {
        prompt: "Fill the empty columns",
        rows: [
          {
            id: "r1",
            cells: {
              company: "Acme",
              raw_title: "CEO",
              source: "Referral",
              feedback: "",
              plan: "",
              lead_tier: "",
              next_step: "",
              summary: "",
              priority: "",
              feeling: "",
            },
          },
        ],
        targetRowIds: ["r1"],
        targetColumnKeys: ["lead_tier", "next_step", "summary", "priority", "feeling"],
      }
      const pending = collect(mockGenerate(req, new AbortController().signal))
      await vi.advanceTimersByTimeAsync(1000)
      const updates = await pending
      expect(updates.map((u) => u.columnKey)).toEqual(["lead_tier", "next_step", "summary", "priority", "feeling"])
      expect(updates.map((u) => u.value)).not.toContain("Needs review")
    } finally {
      vi.useRealTimers()
    }
  })
})

function row(cells: Record<string, string>): OpsRow {
  return { id: "r", cells }
}

async function collect(stream: AsyncIterable<CellUpdate>): Promise<CellUpdate[]> {
  const out: CellUpdate[] = []
  for await (const update of stream) out.push(update)
  return out
}
