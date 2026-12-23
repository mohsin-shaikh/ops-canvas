import type { OpsRow, Sheet } from "../types/workspace"

const seed: [string, string, string, string][] = [
  ["Brightside Dental Group", "7850.00", "47", "Office manager says payment is stuck in approval"],
  ["Hartley & Sons Plumbing", "1240.50", "12", "Asked for a copy of the invoice"],
  ["Lone Star Print Co.", "5320.00", "63", "Two voicemails left, no reply"],
  ["Maple Street Bakery", "480.00", "5", ""],
  ["Cascade Auto Repair", "3175.25", "34", "Disputes labor hours on line 3"],
  ["Gulf Coast HVAC", "12400.00", "91", "Promised payment twice, missed both dates"],
  ["Pinecrest Veterinary", "2090.00", "0", "Pays by ACH on the due date"],
  ["Riverbend Landscaping", "6715.00", "28", "Seasonal cash flow, wants a payment plan"],
  ["Summit Realty Partners", "940.00", "19", "New AP contact, resend to billing"],
  ["Oak & Iron Fitness", "4500.00", "72", "Card on file declined"],
]

const rows: OpsRow[] = seed.map(([customer, amount, overdue, notes], i) => ({
  id: `row-${i + 1}`,
  cells: { customer, amount, overdue, notes, category: "", followUp: "", flagged: "" },
}))

export const sampleSheet: Sheet = {
  name: "Overdue invoices",
  columns: [
    { key: "customer", label: "Customer", type: "text", width: 210 },
    { key: "amount", label: "Invoice Amount", type: "currency", width: 145 },
    { key: "overdue", label: "Days Overdue", type: "number", width: 135 },
    { key: "notes", label: "Notes", type: "text", width: 310 },
    { key: "category", label: "Category", type: "text", width: 150 },
    { key: "followUp", label: "Follow-Up Action", type: "text", width: 330 },
    { key: "flagged", label: "Flagged", type: "boolean", width: 90 },
  ],
  rows,
}
