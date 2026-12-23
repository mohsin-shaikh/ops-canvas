import { describe, expect, it } from "vitest"
import { parsePaste } from "./clipboard"
import { parseCsv } from "./csv"
import type { OpsRow, Sheet } from "../types/workspace"

const sheet: Sheet = parseCsv(
  [
    "Customer,Invoice Amount,Days Overdue,Notes,Category,Follow-Up Action",
    "Acme,1200.00,40,Called,,",
    "Beta,300.00,5,,,",
    "Gamma,9000.00,70,,,",
  ].join("\n"),
  "Invoices",
)

const sheetWithIds: Sheet = {
  name: "ids",
  columns: [
    { key: "customer", label: "Customer", type: "text", width: 120 },
    { key: "notes", label: "Notes", type: "text", width: 120 },
  ],
  rows: [
    { id: "row-1", cells: { customer: "A", notes: "" } },
    { id: "row-10", cells: { customer: "B", notes: "" } },
    { id: "custom", cells: { customer: "C", notes: "" } },
  ],
}

function expectAppend(text: string, target: Sheet = sheet): OpsRow[] {
  const paste = parsePaste(text, target)
  if (paste?.mode !== "append") throw new Error(`expected append, got ${paste?.mode}`)
  return paste.rows
}

function expectReplace(text: string, target: Sheet = sheet): Sheet {
  const paste = parsePaste(text, target)
  if (paste?.mode !== "replace") throw new Error(`expected replace, got ${paste?.mode}`)
  return paste.sheet
}

describe("parsePaste: what is a table", () => {
  it("returns null for plain text with no tab outside quotes", () => {
    expect(parsePaste("just a note\nanother line", sheet)).toBeNull()
    expect(parsePaste("a,b,c\n1,2,3", sheet)).toBeNull()
  })

  it("returns null for a tab that only appears inside quotes", () => {
    expect(parsePaste('"one\ttwo"', sheet)).toBeNull()
  })

  it("returns null when the text is only blanks", () => {
    expect(parsePaste("", sheet)).toBeNull()
    expect(parsePaste("  \n\t\t\n\r\n", sheet)).toBeNull()
  })
})

describe("parsePaste: Excel and Google Sheets text", () => {
  it("reads Excel text with CRLF, a trailing newline and quoted cells with tabs, newlines and doubled quotes", () => {
    const excel =
      'Customer\tInvoice Amount\tDays Overdue\tNotes\tCategory\tFollow-Up Action\r\n' +
      'Delta Co\t$2,500.00\t33\t"Said ""call Monday""\r\nthen email"\t\t\r\n' +
      '"Echo\tSupply"\t(75.50)\t3\tIn stock\t\t\r\n'
    const rows = expectAppend(excel)
    expect(rows).toHaveLength(2)
    expect(rows[0]!.cells).toEqual({
      customer: "Delta Co",
      invoice_amount: "2500.00",
      days_overdue: "33",
      notes: 'Said "call Monday"\r\nthen email',
      category: "",
      follow_up_action: "",
    })
    expect(rows[1]!.cells["customer"]).toBe("Echo\tSupply")
    expect(rows[1]!.cells["invoice_amount"]).toBe("-75.50")
  })

  it("reads Google Sheets text with LF endings, no trailing newline and a blank row in between", () => {
    const sheets = "Customer\tInvoice Amount\tDays Overdue\nZeta LLC\t\t12\n\t\t\nEta Inc\t450\t0"
    const rows = expectAppend(sheets)
    expect(rows.map((r) => r.cells["customer"])).toEqual(["Zeta LLC", "Eta Inc"])
    expect(rows[0]!.cells["invoice_amount"]).toBe("")
    expect(rows[1]!.cells["invoice_amount"]).toBe("450")
  })

  it("keeps a quote that sits in the middle of a cell as a literal character", () => {
    const text = 'Item\tSize\n5" pipe\tOne\nFitting\t2"'
    const sheetOut = expectReplace(text)
    expect(sheetOut.rows.map((r) => r.cells["item"])).toEqual(['5" pipe', "Fitting"])
    expect(sheetOut.rows.map((r) => r.cells["size"])).toEqual(["One", '2"'])
  })

  it("reads an unbalanced opening quote literally instead of throwing", () => {
    const text = 'Customer\tNote\n"Smith\tcalled\nJones\tpaid'
    const sheetOut = expectReplace(text)
    expect(sheetOut.rows.map((r) => r.cells["customer"])).toEqual(['"Smith', "Jones"])
    expect(sheetOut.rows.map((r) => r.cells["note"])).toEqual(["called", "paid"])
  })

  it("parses 50,000 rows quickly", () => {
    const lines = ["Customer\tInvoice Amount\tDays Overdue"]
    for (let i = 0; i < 50_000; i++) lines.push(`Customer ${i}\t$${i}.00\t${i % 90}`)
    const started = performance.now()
    const rows = expectAppend(lines.join("\n"))
    expect(performance.now() - started).toBeLessThan(2000)
    expect(rows).toHaveLength(50_000)
    expect(rows[49_999]!.cells["invoice_amount"]).toBe("49999.00")
  })
})

describe("parsePaste: headers that match the sheet", () => {
  it("appends rows mapped by column name, ignoring case and punctuation, with blanks for missing columns", () => {
    const rows = expectAppend("customer\tfollow up action\tinvoice amount\nNew Co\tCall\t$1,240.50")
    expect(rows).toHaveLength(1)
    expect(rows[0]!.cells).toEqual({
      customer: "New Co",
      invoice_amount: "1240.50",
      days_overdue: "",
      notes: "",
      category: "",
      follow_up_action: "Call",
    })
  })

  it("normalises booleans and keeps values that do not fit the column as typed", () => {
    const boolSheet = parseCsv("Name,Paid,Amount\nA,yes,10\n")
    const rows = expectAppend("Name\tPaid\tAmount\nB\tNo\tTBD", boolSheet)
    expect(rows[0]!.cells).toEqual({ name: "B", paid: "false", amount: "TBD" })
  })

  it("accepts a header with no data rows and appends zero rows", () => {
    expect(expectAppend("Customer\tDays Overdue")).toEqual([])
  })

  it("maps Scheduled Date and Duration (hours) to the row schedule instead of treating them as missing", () => {
    const rows = expectAppend("Customer\tScheduled Date\tDuration (hours)\nNew Co\t2026-12-26\t1.3")
    expect(rows[0]).toMatchObject({ scheduledDate: "2026-12-28", durationHours: 1.5 })
    expect(rows[0]!.cells).not.toHaveProperty("scheduled_date")
  })

  it("replaces the sheet when pasted headers include a column the sheet lacks", () => {
    const replaced = expectReplace("Customer\tRegion\nNew Co\tWest")
    expect(replaced.name).toBe("Pasted table")
    expect(replaced.columns.map((c) => c.label)).toEqual(["Customer", "Region"])
    expect(replaced.rows).toEqual([{ id: "row-1", cells: { customer: "New Co", region: "West" } }])
  })

  it("replaces when a pasted column matches nothing, even if every sheet column is present", () => {
    const replaced = expectReplace("Customer\tInvoice Amount\tDays Overdue\tNotes\tCategory\tFollow-Up Action\tRegion\nA\t1\t2\tn\tc\tf\tWest")
    expect(replaced.columns).toHaveLength(7)
  })

  it("replaces when fewer than half of the headers match", () => {
    const replaced = expectReplace("Customer\tRegion\tOwner\tPhone\nNew Co\tWest\tPat\t555")
    expect(replaced.columns.map((c) => c.label)).toEqual(["Customer", "Region", "Owner", "Phone"])
  })

  it("replaces rather than dropping data under a blank header", () => {
    const replaced = expectReplace("Customer\t\tDays Overdue\nNew Co\tlost?\t9")
    expect(replaced.rows[0]!.cells["column_2"]).toBe("lost?")
  })

  it("replaces when the same sheet column appears twice in the header", () => {
    const replaced = expectReplace("Customer\tCustomer\tNotes\nA\tB\tc")
    expect(replaced.columns.map((c) => c.label)).toEqual(["Customer", "Customer", "Notes"])
  })
})

describe("parsePaste: first row is data", () => {
  it("appends by position when the first row has numbers and fits the sheet", () => {
    const rows = expectAppend("Acme Co\t$800\t12\tLate\t\t")
    expect(rows[0]!.cells).toEqual({
      customer: "Acme Co",
      invoice_amount: "800",
      days_overdue: "12",
      notes: "Late",
      category: "",
      follow_up_action: "",
    })
  })

  it("treats a first row with blanks as data", () => {
    const rows = expectAppend("Acme Co\t\tNotes only")
    expect(rows[0]!.cells).toMatchObject({ customer: "Acme Co", invoice_amount: "", days_overdue: "Notes only" })
  })

  it("treats a first row with duplicate values as data", () => {
    const rows = expectAppend("TBD\tTBD\nA\tB")
    expect(rows[0]!.cells["customer"]).toBe("TBD")
    expect(rows).toHaveLength(2)
  })

  it("treats a first row with a date or yes/no value as data", () => {
    expect(expectAppend("Acme\tDec 23, 2026\nBeta\tDec 24, 2026")).toHaveLength(2)
    expect(expectAppend("Acme\tyes\nBeta\tno")[1]!.cells["customer"]).toBe("Beta")
  })

  it("replaces with generated headers when the data has more columns than the sheet", () => {
    const replaced = expectReplace("A\t1\tx\tyes\t5\t6\t7\nB\t2\ty\tno\t5\t6\t8")
    expect(replaced.columns.map((c) => c.label)).toEqual([
      "Column 1",
      "Column 2",
      "Column 3",
      "Column 4",
      "Column 5",
      "Column 6",
      "Column 7",
    ])
    expect(replaced.rows).toHaveLength(2)
  })

  it("treats a single text-only row with no match as data and appends it by position", () => {
    const rows = expectAppend("Acme\tBig\tFree")
    expect(rows).toHaveLength(1)
    expect(rows[0]!.cells["customer"]).toBe("Acme")
  })

  it("replaces with generated headers when a single unmatched text row is wider than the sheet", () => {
    const replaced = expectReplace("A\tB\tC\tD\tE\tF\tG")
    expect(replaced.columns[0]!.label).toBe("Column 1")
    expect(replaced.rows).toHaveLength(1)
  })

  it("replaces with the first row as header when it is text-only and several rows follow", () => {
    const replaced = expectReplace("Region\tOwner\nWest\tPat\nEast\tSam")
    expect(replaced.columns.map((c) => c.label)).toEqual(["Region", "Owner"])
    expect(replaced.rows.map((r) => r.cells["region"])).toEqual(["West", "East"])
  })
})

describe("parsePaste: rows and ids", () => {
  it("drops entirely blank rows", () => {
    const rows = expectAppend("Customer\tDays Overdue\n\t\nA\t1\n\t\t\nB\t2\n")
    expect(rows.map((r) => r.cells["customer"])).toEqual(["A", "B"])
  })

  it("continues row numbering past the highest row-N in the sheet", () => {
    const rows = expectAppend("Customer\tNotes\nNew\tx\nNewer\ty", sheetWithIds)
    expect(rows.map((r) => r.id)).toEqual(["row-11", "row-12"])
  })

  it("never reuses an id that already exists in the sheet", () => {
    const tricky: Sheet = {
      ...sheetWithIds,
      rows: [...sheetWithIds.rows, { id: "row-11", cells: { customer: "D" } }],
    }
    const rows = expectAppend("Customer\tNotes\nNew\tx", tricky)
    expect(rows[0]!.id).toBe("row-12")
  })

  it("gives every appended row a string for every column key", () => {
    const rows = expectAppend("Customer\tDays Overdue\nOnly\t3")
    for (const row of rows) {
      expect(Object.keys(row.cells).sort()).toEqual(sheet.columns.map((c) => c.key).sort())
      for (const value of Object.values(row.cells)) expect(typeof value).toBe("string")
    }
  })
})

describe("parsePaste: replace", () => {
  it("builds a typed sheet named Pasted table", () => {
    const replaced = expectReplace("Company\tAmount\tPaid\nAcme\t$12.00\tyes\nBeta\t3\tno")
    expect(replaced.name).toBe("Pasted table")
    expect(replaced.columns.map((c) => [c.key, c.type])).toEqual([
      ["company", "text"],
      ["amount", "currency"],
      ["paid", "boolean"],
    ])
    expect(replaced.rows.map((r) => r.cells)).toEqual([
      { company: "Acme", amount: "12.00", paid: "true" },
      { company: "Beta", amount: "3", paid: "false" },
    ])
  })

  it("does not add a column for trailing tabs that are blank everywhere", () => {
    const replaced = expectReplace("Company\tRegion\t\t\nA\tWest\t\t\nB\tEast\t\t")
    expect(replaced.columns.map((c) => c.label)).toEqual(["Company", "Region"])
  })
})
