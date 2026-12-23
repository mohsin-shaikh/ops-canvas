import { describe, expect, it } from "vitest"
import { templates } from "./templates"
import { parseCsv, sheetToCsv } from "./csv"
import type { Sheet } from "../types/workspace"

const byName = (name: string): Sheet => templates.find((t) => t.name === name)!.sheet
const labels = (sheet: Sheet) => sheet.columns.map((c) => c.label)
const emptyColumns = (sheet: Sheet) =>
  sheet.columns.filter((c) => sheet.rows.every((r) => (r.cells[c.key] ?? "") === "")).map((c) => c.label)

describe("templates: shape", () => {
  it("has exactly three templates with unique ids and names", () => {
    expect(templates).toHaveLength(3)
    expect(new Set(templates.map((t) => t.id)).size).toBe(3)
    expect(new Set(templates.map((t) => t.name)).size).toBe(3)
  })

  it("gives each template a short one-line description and a sheet with the template's name", () => {
    for (const t of templates) {
      expect(t.description.length).toBeGreaterThan(0)
      expect(t.description).not.toContain("\n")
      expect(t.description.length).toBeLessThanOrEqual(90)
      expect(t.sheet.name).toBe(t.name)
    }
  })

  it("has 12 to 15 rows per template with ids row-1, row-2, ...", () => {
    for (const t of templates) {
      expect(t.sheet.rows.length).toBeGreaterThanOrEqual(12)
      expect(t.sheet.rows.length).toBeLessThanOrEqual(15)
      expect(t.sheet.rows.map((r) => r.id)).toEqual(t.sheet.rows.map((_, i) => `row-${i + 1}`))
    }
  })

  it("gives every row a string for every column key, with no schedule fields", () => {
    for (const t of templates) {
      const keys = t.sheet.columns.map((c) => c.key)
      for (const row of t.sheet.rows) {
        expect(Object.keys(row.cells).sort()).toEqual([...keys].sort())
        for (const key of keys) expect(typeof row.cells[key]).toBe("string")
        expect(row.scheduledDate).toBeUndefined()
        expect(row.durationHours).toBeUndefined()
      }
    }
  })

  it("uses lowercase snake_case keys, unique per template, and sensible widths", () => {
    for (const t of templates) {
      const keys = t.sheet.columns.map((c) => c.key)
      expect(new Set(keys).size).toBe(keys.length)
      for (const column of t.sheet.columns) {
        expect(column.key).toMatch(/^[a-z0-9]+(_[a-z0-9]+)*$/)
        expect(column.key).toBe(
          column.label
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "_")
            .replace(/^_+|_+$/g, ""),
        )
        expect(column.width).toBeGreaterThanOrEqual(90)
        expect(column.width).toBeLessThanOrEqual(340)
      }
    }
  })

  it("has no emoji, email addresses or phone numbers", () => {
    for (const t of templates) {
      const text = JSON.stringify(t.sheet)
      expect(text).not.toMatch(/\p{Extended_Pictographic}/u)
      expect(text).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+/)
      expect(text).not.toMatch(/\(?\d{3}\)?[-. ]\d{3}[-. ]\d{4}/)
    }
  })

  it("round-trips through the CSV export and import", () => {
    for (const t of templates) {
      const again = parseCsv(sheetToCsv(t.sheet), t.name)
      expect(again.columns.map((c) => [c.label, c.type])).toEqual(t.sheet.columns.map((c) => [c.label, c.type]))
      expect(again.rows.map((r) => r.cells)).toEqual(t.sheet.rows.map((r) => r.cells))
    }
  })
})

describe("templates: Overdue QuickBooks Invoices", () => {
  const sheet = byName("Overdue QuickBooks Invoices")

  it("has the required columns and types", () => {
    expect(labels(sheet)).toEqual([
      "Customer",
      "Invoice Amount",
      "Days Overdue",
      "Notes",
      "Category",
      "Follow-Up Action",
    ])
    expect(sheet.columns.find((c) => c.label === "Invoice Amount")!.type).toBe("currency")
    expect(sheet.columns.find((c) => c.label === "Days Overdue")!.type).toBe("number")
  })

  it("leaves Category and Follow-Up Action empty", () => {
    expect(emptyColumns(sheet)).toEqual(expect.arrayContaining(["Category", "Follow-Up Action"]))
    expect(sheet.rows.every((r) => r.cells["category"] === "" && r.cells["follow_up_action"] === "")).toBe(true)
  })

  it("has enough large, old invoices to make the demo interesting", () => {
    const amount = (r: Sheet["rows"][number]) => Number(r.cells["invoice_amount"])
    const days = (r: Sheet["rows"][number]) => Number(r.cells["days_overdue"])
    expect(sheet.rows.filter((r) => days(r) > 30 && amount(r) > 5000).length).toBeGreaterThanOrEqual(5)
    expect(sheet.rows.filter((r) => amount(r) > 10000).length).toBeGreaterThanOrEqual(2)
    expect(sheet.rows.filter((r) => days(r) <= 5).length).toBeGreaterThanOrEqual(2)
  })

  it("stores amounts and days as plain numbers", () => {
    for (const r of sheet.rows) {
      expect(r.cells["invoice_amount"]).toMatch(/^\d+(\.\d{2})?$/)
      expect(r.cells["days_overdue"]).toMatch(/^\d+$/)
    }
  })
})

describe("templates: HubSpot Lead Cleanup", () => {
  const sheet = byName("HubSpot Lead Cleanup")

  it("has the required columns, with Lead Tier and Next Step empty", () => {
    expect(labels(sheet)).toEqual(["Company", "Raw Title", "Source", "Notes", "Lead Tier", "Next Step"])
    expect(sheet.rows.every((r) => r.cells["lead_tier"] === "" && r.cells["next_step"] === "")).toBe(true)
  })

  it("has messy raw titles and some blank sources", () => {
    const titles = sheet.rows.map((r) => r.cells["raw_title"])
    expect(titles).toContain("vp ops / co-owner")
    expect(titles).toContain("Mgr., Accounts Payable")
    expect(sheet.rows.filter((r) => r.cells["source"] === "").length).toBeGreaterThanOrEqual(2)
  })
})

describe("templates: Customer Feedback Triage", () => {
  const sheet = byName("Customer Feedback Triage")

  it("has the required columns, with Feeling, Priority and Next Step empty", () => {
    expect(labels(sheet)).toEqual(["Customer", "Feedback", "Plan", "Feeling", "Priority", "Next Step"])
    expect(sheet.rows.every((r) => r.cells["feeling"] === "" && r.cells["priority"] === "" && r.cells["next_step"] === "")).toBe(true)
  })

  it("uses only the four plan names", () => {
    const plans = new Set(sheet.rows.map((r) => r.cells["plan"]))
    expect([...plans].every((p) => ["Free", "Starter", "Pro", "Business"].includes(p!))).toBe(true)
    expect(plans.size).toBe(4)
  })

  it("has feedback that is one or two sentences", () => {
    for (const r of sheet.rows) {
      const sentences = r.cells["feedback"]!.split(/[.!?](\s|$)/).filter((s) => s.trim() !== "")
      expect(sentences.length).toBeGreaterThanOrEqual(1)
      expect(sentences.length).toBeLessThanOrEqual(3)
    }
  })
})

describe("templates: immutability", () => {
  it("templates are not changed by parsing or exporting them", () => {
    const before = JSON.stringify(templates)
    for (const t of templates) parseCsv(sheetToCsv(t.sheet), t.name)
    expect(JSON.stringify(templates)).toBe(before)
  })
})
