import { afterEach, describe, expect, it, vi } from "vitest"
import { downloadCsv, normalizeCell, parseCsv, sheetFromRecords, sheetToCsv, splitRecords } from "./csv"
import type { Sheet } from "../types/workspace"

const col = (sheet: Sheet, key: string) => sheet.columns.find((c) => c.key === key)!

describe("parseCsv: RFC 4180 parsing", () => {
  it("handles quoted fields, escaped quotes, commas and newlines inside quotes", () => {
    const sheet = parseCsv('name,note\r\n"Smith, J","He said ""hi"""\r\n"A","line1\nline2"\r\n')
    expect(sheet.rows.map((r) => r.cells)).toEqual([
      { name: "Smith, J", note: 'He said "hi"' },
      { name: "A", note: "line1\nline2" },
    ])
  })

  it("accepts LF and CRLF line endings", () => {
    expect(parseCsv("a,b\n1,2\n").rows[0]!.cells).toEqual({ a: "1", b: "2" })
    expect(parseCsv("a,b\r\n1,2\r\n").rows[0]!.cells).toEqual({ a: "1", b: "2" })
  })

  it("strips a leading BOM", () => {
    const sheet = parseCsv("\uFEFFCustomer,Amount\nAcme,10\n")
    expect(sheet.columns[0]!.label).toBe("Customer")
    expect(sheet.columns[0]!.key).toBe("customer")
  })

  it("skips trailing and blank lines", () => {
    const sheet = parseCsv("a,b\n1,2\n\n3,4\n\n\n")
    expect(sheet.rows).toHaveLength(2)
    expect(sheet.rows.map((r) => r.id)).toEqual(["row-1", "row-2"])
  })

  it("pads short rows with empty strings", () => {
    const sheet = parseCsv("a,b,c\n1\n")
    expect(sheet.rows[0]!.cells).toEqual({ a: "1", b: "", c: "" })
  })

  it("creates generated columns for extra fields", () => {
    const sheet = parseCsv("a,b\n1,2,3\n")
    expect(sheet.columns.map((c) => c.label)).toEqual(["a", "b", "Column 3"])
    expect(sheet.rows[0]!.cells["column_3"]).toBe("3")
  })

  it("names blank headers Column N", () => {
    const sheet = parseCsv(",Name,\n1,x,2\n")
    expect(sheet.columns.map((c) => c.label)).toEqual(["Column 1", "Name", "Column 3"])
  })

  it("keeps duplicate header labels but gives unique keys", () => {
    const sheet = parseCsv("Amount,Amount,Amount\n1,2,3\n")
    expect(sheet.columns.map((c) => c.label)).toEqual(["Amount", "Amount", "Amount"])
    expect(sheet.columns.map((c) => c.key)).toEqual(["amount", "amount_2", "amount_3"])
  })

  it("never produces a __proto__ key and always returns safe slugs", () => {
    const sheet = parseCsv("__proto__,Invoice #,金额\n1,2,3\n")
    const keys = sheet.columns.map((c) => c.key)
    expect(keys).not.toContain("__proto__")
    expect(new Set(keys).size).toBe(keys.length)
    for (const key of keys) expect(key).toMatch(/^[a-z0-9_]+$/)
    expect(Object.keys(sheet.rows[0]!.cells)).not.toContain("__proto__")
  })

  it("assigns row ids row-1, row-2, ...", () => {
    expect(parseCsv("a\n1\n2\n3\n").rows.map((r) => r.id)).toEqual(["row-1", "row-2", "row-3"])
  })

  it("accepts a header with no rows", () => {
    const sheet = parseCsv("Customer,Amount\n")
    expect(sheet.rows).toEqual([])
    expect(sheet.columns.map((c) => c.label)).toEqual(["Customer", "Amount"])
  })

  it("uses the given name, with a default", () => {
    expect(parseCsv("a\n1\n", "Q3 invoices").name).toBe("Q3 invoices")
    expect(parseCsv("a\n1\n").name).toBeTruthy()
  })
})

describe("parseCsv: errors", () => {
  it("throws a readable error for an empty file", () => {
    expect(() => parseCsv("")).toThrow(/empty/i)
    expect(() => parseCsv("  \n\n ")).toThrow(/empty/i)
  })

  it("throws a readable error when there is no header", () => {
    expect(() => parseCsv("\n\n")).toThrow(/empty/i)
    expect(() => parseCsv("\uFEFF")).toThrow(/empty/i)
  })

  it("throws for an unterminated quote", () => {
    expect(() => parseCsv('a,b\n1,"open value\n2,3\n')).toThrow(/quoted value.*closing/i)
  })
})

describe("parseCsv: boolean inference", () => {
  it("normalizes true/false/yes/no to true/false", () => {
    const sheet = parseCsv("paid\nYes\nno\nTRUE\nfalse\n")
    expect(col(sheet, "paid").type).toBe("boolean")
    expect(sheet.rows.map((r) => r.cells["paid"])).toEqual(["true", "false", "true", "false"])
  })

  it("keeps empty cells empty in boolean columns", () => {
    const sheet = parseCsv("ok,id2\nyes,1\n,2\nno,3\n")
    expect(sheet.rows.map((r) => r.cells["ok"])).toEqual(["true", "", "false"])
  })

  it("does not call a column boolean when some values are not boolean-like", () => {
    expect(col(parseCsv("status\nyes\nmaybe\n"), "status").type).toBe("text")
  })

  it("makes an all-empty column text, except a flag column which is boolean", () => {
    const sheet = parseCsv("Category,Flagged\n,\n,\n")
    expect(col(sheet, "category").type).toBe("text")
    expect(col(sheet, "flagged").type).toBe("boolean")
  })
})

describe("parseCsv: currency and numbers", () => {
  it("detects currency when some values have a dollar sign and strips it", () => {
    const sheet = parseCsv('Total,Count\n"$1,234.50",3\n$99,4\n')
    expect(col(sheet, "total").type).toBe("currency")
    expect(sheet.rows.map((r) => r.cells["total"])).toEqual(["1234.50", "99"])
  })

  it("detects currency from an amount-like header even without $ signs", () => {
    const sheet = parseCsv("Invoice Amount\n7850.00\n480\n")
    expect(col(sheet, "invoice_amount").type).toBe("currency")
    expect(sheet.rows[0]!.cells["invoice_amount"]).toBe("7850.00")
  })

  it("accepts parenthesised values as negative", () => {
    const sheet = parseCsv('Balance,Other\n"(1,234.50)",1\n10,1\n')
    expect(sheet.rows.map((r) => r.cells["balance"])).toEqual(["-1234.50", "10"])
  })

  it("detects plain numbers", () => {
    const sheet = parseCsv("Days Overdue\n47\n0\n-3\n")
    expect(col(sheet, "days_overdue").type).toBe("number")
    expect(sheet.rows.map((r) => r.cells["days_overdue"])).toEqual(["47", "0", "-3"])
  })

  it("keeps a plain numeric column without a $ or amount header as a number, not currency", () => {
    expect(col(parseCsv("Qty\n1\n2.5\n"), "qty").type).toBe("number")
  })

  it("keeps values with leading zeros as text", () => {
    const sheet = parseCsv("Code\n007\n120\n")
    expect(col(sheet, "code").type).toBe("text")
    expect(sheet.rows[0]!.cells["code"]).toBe("007")
  })

  it("keeps long ids over 15 digits as text", () => {
    const sheet = parseCsv("Reference\n1234567890123456\n5\n")
    expect(col(sheet, "reference").type).toBe("text")
    expect(sheet.rows[0]!.cells["reference"]).toBe("1234567890123456")
  })

  it("keeps id, zip and phone columns as text even when all digits", () => {
    const sheet = parseCsv("Customer ID,ZIP,Phone\n42,78701,5125550100\n")
    expect(col(sheet, "customer_id").type).toBe("text")
    expect(col(sheet, "zip").type).toBe("text")
    expect(col(sheet, "phone").type).toBe("text")
  })

  it("does not treat a header like Paid as an id column", () => {
    expect(col(parseCsv("Paid\n10\n20\n"), "paid").type).toBe("number")
  })

  it("makes mixed numeric and text columns text", () => {
    const sheet = parseCsv("Amount\n10\nTBD\n")
    expect(col(sheet, "amount").type).toBe("text")
    expect(sheet.rows[1]!.cells["amount"]).toBe("TBD")
  })

  it("treats an all-empty amount column as text", () => {
    expect(col(parseCsv("Amount\n\n\n"), "amount").type).toBe("text")
  })
})

describe("parseCsv: widths", () => {
  it("keeps widths between 90 and 340", () => {
    const sheet = parseCsv(`a,b,c\n,${"x".repeat(500)},\n`)
    for (const c of sheet.columns) {
      expect(c.width).toBeGreaterThanOrEqual(90)
      expect(c.width).toBeLessThanOrEqual(340)
    }
  })

  it("widens columns with longer content", () => {
    const sheet = parseCsv("Short,Notes\n1,a\n2,a fairly long note about the invoice and a payment plan\n")
    expect(col(sheet, "notes").width).toBeGreaterThan(col(sheet, "short").width)
  })
})

describe("sheetToCsv", () => {
  it("writes labels as headers with CRLF line endings", () => {
    const sheet = parseCsv("Customer,Amount\nAcme,10\n")
    expect(sheetToCsv(sheet)).toBe("Customer,Amount\r\nAcme,10\r\n")
  })

  it("quotes values containing commas, quotes or line breaks", () => {
    const sheet = parseCsv('Note\n"a, b"\n"say ""x"""\n"two\nlines"\n')
    expect(sheetToCsv(sheet)).toBe('Note\r\n"a, b"\r\n"say ""x"""\r\n"two\nlines"\r\n')
  })

  it("neutralizes formula injection in text columns", () => {
    const sheet: Sheet = {
      name: "t",
      columns: [{ key: "note", label: "Note", type: "text", width: 120 }],
      rows: ["=1+1", "+cmd", "-2", "@SUM(A1)", "\tcalc", "\rx", "safe"].map((v, i) => ({
        id: `row-${i + 1}`,
        cells: { note: v },
      })),
    }
    const lines = sheetToCsv(sheet).split("\r\n")
    expect(lines[1]).toBe("'=1+1")
    expect(lines[2]).toBe("'+cmd")
    expect(lines[3]).toBe("'-2")
    expect(lines[4]).toBe("'@SUM(A1)")
    expect(lines[5]).toBe("'\tcalc")
    expect(lines[6]).toBe('"\'\rx"')
    expect(lines[7]).toBe("safe")
  })

  it("does not neutralize formula-like values in numeric columns", () => {
    const sheet: Sheet = {
      name: "t",
      columns: [{ key: "n", label: "N", type: "number", width: 100 }],
      rows: [{ id: "row-1", cells: { n: "-2" } }],
    }
    expect(sheetToCsv(sheet)).toBe("N\r\n-2\r\n")
  })

  it("writes empty cells for missing keys", () => {
    const sheet: Sheet = {
      name: "t",
      columns: [
        { key: "a", label: "A", type: "text", width: 100 },
        { key: "b", label: "B", type: "text", width: 100 },
      ],
      rows: [{ id: "row-1", cells: { a: "x" } }],
    }
    expect(sheetToCsv(sheet)).toBe("A,B\r\nx,\r\n")
  })
})

describe("round trip", () => {
  it("parse -> export -> parse keeps labels, types, and values", () => {
    const original = [
      "Customer,Invoice Amount,Days Overdue,Notes,Flagged,Zip",
      '"Hartley & Sons, Plumbing",1240.50,12,"Asked for ""the"" invoice",yes,78701',
      "Lone Star Print Co.,\"$5,320.00\",63,\"Two voicemails",
      "left\",no,75001",
      "Maple Street Bakery,480,5,,,",
      "",
    ].join("\r\n")
    const first = parseCsv(original, "Overdue")
    const second = parseCsv(sheetToCsv(first), "Overdue")

    expect(second.columns.map((c) => [c.key, c.label, c.type])).toEqual(
      first.columns.map((c) => [c.key, c.label, c.type]),
    )
    expect(second.rows).toEqual(first.rows)
    expect(second.name).toBe("Overdue")
    expect(first.rows[0]!.cells["notes"]).toBe('Asked for "the" invoice')
    expect(first.rows[0]!.cells["flagged"]).toBe("true")
    expect(first.rows[1]!.cells["notes"]).toBe("Two voicemails\r\nleft")
    expect(first.rows[1]!.cells["flagged"]).toBe("false")
  })
})

describe("downloadCsv", () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it("downloads a sanitized .csv name through a Blob URL and revokes it", async () => {
    const createObjectURL = vi.fn((_blob: Blob) => "blob:test")
    const revokeObjectURL = vi.fn()
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL, revokeObjectURL }))

    let clicked: HTMLAnchorElement | null = null
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      clicked = this
    })

    downloadCsv({
      name: 'Q3: "Overdue/Invoices"?',
      columns: [{ key: "a", label: "A", type: "text", width: 100 }],
      rows: [{ id: "row-1", cells: { a: "1" } }],
    })

    expect(createObjectURL).toHaveBeenCalledTimes(1)
    const blob = createObjectURL.mock.calls[0]![0]
    expect(blob.type).toContain("text/csv")
    expect(await blob.text()).toContain("A\r\n1\r\n")
    expect(clicked!.download).toBe("Q3 Overdue Invoices.csv")
    expect(clicked!.href).toBe("blob:test")

    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:test")
  })
})

describe("large files", () => {
  it("parses 200,000 rows without overflowing the stack", () => {
    const sheet = parseCsv("a,b\n" + "1,x\n".repeat(200_000))
    expect(sheet.rows).toHaveLength(200_000)
  })
})

describe("schedule columns: export", () => {
  it("appends Scheduled Date and Duration (hours) only when a row has a schedule", () => {
    const sheet: Sheet = {
      name: "t",
      columns: [{ key: "customer", label: "Customer", type: "text", width: 100 }],
      rows: [
        { id: "row-1", cells: { customer: "Acme" }, scheduledDate: "2026-12-24", durationHours: 1.5 },
        { id: "row-2", cells: { customer: "Beta" } },
        { id: "row-3", cells: { customer: "Gamma" }, durationHours: 2 },
      ],
    }
    expect(sheetToCsv(sheet)).toBe(
      "Customer,Scheduled Date,Duration (hours)\r\nAcme,2026-12-24,1.5\r\nBeta,,\r\nGamma,,2\r\n",
    )
  })

  it("adds no schedule columns when no row has a schedule", () => {
    const sheet: Sheet = {
      name: "t",
      columns: [{ key: "customer", label: "Customer", type: "text", width: 100 }],
      rows: [{ id: "row-1", cells: { customer: "Acme" } }],
    }
    expect(sheetToCsv(sheet)).toBe("Customer\r\nAcme\r\n")
  })
})

describe("schedule columns: import", () => {
  it("turns valid Scheduled Date and Duration (hours) columns into row fields", () => {
    const sheet = parseCsv(
      "Customer,Scheduled Date,Duration (hours)\nAcme,2026-12-24,1.5\nBeta,,\nGamma,2026-12-28,40\n",
    )
    expect(sheet.columns.map((c) => c.label)).toEqual(["Customer"])
    expect(sheet.rows).toEqual([
      { id: "row-1", cells: { customer: "Acme" }, scheduledDate: "2026-12-24", durationHours: 1.5 },
      { id: "row-2", cells: { customer: "Beta" } },
      { id: "row-3", cells: { customer: "Gamma" }, scheduledDate: "2026-12-28", durationHours: 40 },
    ])
  })

  it("matches headers case-insensitively and ignores surrounding spaces", () => {
    const sheet = parseCsv(" customer ,  scheduled DATE ,DURATION (HOURS)\nAcme,2026-12-24,2\n")
    expect(sheet.columns.map((c) => c.label)).toEqual(["customer"])
    expect(sheet.rows[0]).toMatchObject({ scheduledDate: "2026-12-24", durationHours: 2 })
  })

  it("keeps a schedule column as an ordinary column when a value is not a real date", () => {
    const sheet = parseCsv("Customer,Scheduled Date\nAcme,2026-02-30\n")
    expect(sheet.columns.map((c) => c.key)).toEqual(["customer", "scheduled_date"])
    expect(sheet.rows[0]!.scheduledDate).toBeUndefined()
    expect(sheet.rows[0]!.cells["scheduled_date"]).toBe("2026-02-30")
  })

  it("keeps a duration column as an ordinary column when a value is out of range or not a plain number", () => {
    for (const bad of ["0", "-1", "41", "1,5", "two", "1e1"]) {
      const sheet = parseCsv(`Customer,Duration (hours)\nAcme,"${bad}"\n`)
      expect(sheet.columns.map((c) => c.key)).toEqual(["customer", "duration_hours"])
      expect(sheet.rows[0]!.durationHours).toBeUndefined()
    }
  })

  it("converts a valid schedule column even when the other one stays ordinary", () => {
    const sheet = parseCsv("Customer,Scheduled Date,Duration (hours)\nAcme,2026-12-24,soon\n")
    expect(sheet.columns.map((c) => c.key)).toEqual(["customer", "duration_hours"])
    expect(sheet.rows[0]).toMatchObject({ scheduledDate: "2026-12-24" })
    expect(sheet.rows[0]!.durationHours).toBeUndefined()
  })

  it("keeps schedule columns as ordinary columns when nothing else would remain", () => {
    const sheet = parseCsv("Scheduled Date,Duration (hours)\n2026-12-24,2\n")
    expect(sheet.columns.map((c) => c.key)).toEqual(["scheduled_date", "duration_hours"])
    expect(sheet.rows[0]!.scheduledDate).toBeUndefined()
  })

  it("uses the last valid header when a label appears twice", () => {
    const sheet = parseCsv("Customer,Scheduled Date,Scheduled Date\nAcme,soon,2026-12-24\n")
    expect(sheet.columns.map((c) => c.key)).toEqual(["customer", "scheduled_date"])
    expect(sheet.rows[0]!.cells["scheduled_date"]).toBe("soon")
    expect(sheet.rows[0]!.scheduledDate).toBe("2026-12-24")
  })
})

describe("schedule columns: round trip", () => {
  it("export then import keeps the schedule fields, columns and values", () => {
    const original = parseCsv(
      "Customer,Amount,Scheduled Date,Duration (hours)\n" +
        "Acme,\"$1,200\",2026-12-24,4\n" +
        "Beta,300,,\n" +
        "Gamma,9000,2026-12-28,0.5\n",
      "Schedule",
    )
    const exported = sheetToCsv(original)
    expect(exported.split("\r\n")[0]).toBe("Customer,Amount,Scheduled Date,Duration (hours)")

    const again = parseCsv(exported, "Schedule")
    expect(again.columns.map((c) => [c.key, c.label, c.type])).toEqual(
      original.columns.map((c) => [c.key, c.label, c.type]),
    )
    expect(again.rows).toEqual(original.rows)
    expect(again.rows[1]!.scheduledDate).toBeUndefined()
    expect(again.rows[2]!.durationHours).toBe(0.5)
  })

  it("keeps an ordinary Scheduled Date column that has invalid values next to the schedule field", () => {
    const sheet: Sheet = {
      name: "t",
      columns: [
        { key: "customer", label: "Customer", type: "text", width: 100 },
        { key: "note_date", label: "Scheduled Date", type: "text", width: 100 },
      ],
      rows: [{ id: "row-1", cells: { customer: "Acme", note_date: "soon" }, scheduledDate: "2026-12-24" }],
    }
    const again = parseCsv(sheetToCsv(sheet))
    expect(again.columns.map((c) => c.key)).toEqual(["customer", "scheduled_date"])
    expect(again.rows[0]!.cells["scheduled_date"]).toBe("soon")
    expect(again.rows[0]!.scheduledDate).toBe("2026-12-24")
  })
})

describe("imported schedule", () => {
  it("snaps weekend dates and odd durations to the timeline's grid", () => {
    const { rows } = parseCsv("Name,Scheduled Date,Duration (hours)\nA,2026-12-26,1.3\n")
    expect(rows[0]).toMatchObject({ scheduledDate: "2026-12-28", durationHours: 1.5 })
  })
})

describe("splitRecords and normalizeCell", () => {
  it("splits on a given delimiter and keeps quoted delimiters", () => {
    expect(splitRecords('a\tb\t"c\td"\n', "\t")).toEqual([["a", "b", "c\td"]])
  })

  it("in lenient mode, opens quoted cells only at the start of a cell and keeps unbalanced quotes literal", () => {
    expect(splitRecords('5" pipe\tx\n', "\t", true)).toEqual([['5" pipe', "x"]])
    expect(splitRecords('"open\tx\n', "\t", true)).toEqual([['"open', "x"]])
  })

  it("normalises values to a column type the way parseCsv does", () => {
    expect(normalizeCell(" $1,234.50 ", "currency")).toBe("1234.50")
    expect(normalizeCell("(20)", "number")).toBe("-20")
    expect(normalizeCell("Yes", "boolean")).toBe("true")
    expect(normalizeCell("maybe", "boolean")).toBe("maybe")
    expect(normalizeCell("TBD", "number")).toBe("TBD")
    expect(normalizeCell("007", "number")).toBe("007")
    expect(normalizeCell("anything", "text")).toBe("anything")
  })

  it("exposes sheetFromRecords with the same inference as parseCsv", () => {
    const records = [
      ["Customer", "Amount"],
      ["Acme", "$1,200"],
    ]
    expect(sheetFromRecords(records, "x")).toEqual(parseCsv("Customer,Amount\nAcme,\"$1,200\"\n", "x"))
  })
})
