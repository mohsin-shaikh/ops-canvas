import type { ColumnType, OpsColumn, OpsRow, Sheet } from "../types/workspace"

export interface Template {
  id: string
  name: string
  description: string
  /** Read-only. Copy before editing. */
  sheet: Sheet
}

type ColumnSpec = [label: string, type: ColumnType, width: number]

const keyOf = (label: string) => label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "")

/** Builds a sheet from column specs and rows given in column order. Empty columns come in as "". */
function buildSheet(name: string, specs: ColumnSpec[], data: string[][]): Sheet {
  const columns: OpsColumn[] = specs.map(([label, type, width]) => ({ key: keyOf(label), label, type, width }))
  const rows: OpsRow[] = data.map((values, i) => ({
    id: `row-${i + 1}`,
    cells: Object.fromEntries(columns.map((column, j) => [column.key, values[j] ?? ""])),
  }))
  return { name, columns, rows }
}

const overdueInvoices = buildSheet(
  "Overdue QuickBooks Invoices",
  [
    ["Customer", "text", 210],
    ["Invoice Amount", "currency", 145],
    ["Days Overdue", "number", 135],
    ["Notes", "text", 310],
    ["Category", "text", 150],
    ["Follow-Up Action", "text", 330],
  ],
  [
    ["Harbor Point Dental Group", "12840.00", "74", "Practice manager says approval is stuck with the owner", "", ""],
    ["Redwood Pottery Supply", "2185.50", "12", "Asked for a copy of the invoice", "", ""],
    ["Keystone Machine Works", "18400.00", "96", "Two payment dates missed, wants a payment plan", "", ""],
    ["Mesa Verde Tacos", "640.00", "4", "", "", ""],
    ["Ironwood Civil Engineering", "7725.75", "41", "Disputes two change orders on line 3", "", ""],
    ["Bluefin Coffee Roasters", "3120.00", "33", "Owner out until the 8th, call back", "", ""],
    ["Peachtree Pediatrics", "5980.00", "0", "Pays by ACH on the due date", "", ""],
    ["Granite State Roofing", "11350.40", "58", "Card on file declined twice", "", ""],
    ["Cedar Hill Landscaping", "940.00", "19", "New AP contact, resend to billing", "", ""],
    ["Lakeshore Title & Escrow", "15200.00", "35", "Deposit received, balance pending wire confirmation", "", ""],
    ["Prairie Wind Solar Installers", "6480.00", "47", "Asked for net-60 terms", "", ""],
    ["Tidewater Marine Supply", "830.25", "2", "Paid part, remainder promised Friday", "", ""],
    ["Copperline Fitness Studio", "5240.00", "88", "Closed one location, contact the new owner", "", ""],
    ["Sandhill Veterinary Clinic", "2090.00", "0", "", "", ""],
    ["Eastgate Property Management", "9875.00", "66", "Owner asked for an itemized statement", "", ""],
  ],
)

const hubspotLeads = buildSheet(
  "HubSpot Lead Cleanup",
  [
    ["Company", "text", 210],
    ["Raw Title", "text", 190],
    ["Source", "text", 150],
    ["Notes", "text", 310],
    ["Lead Tier", "text", 120],
    ["Next Step", "text", 330],
  ],
  [
    ["Juniper Creek Animal Hospital", "vp ops / co-owner", "Web Form", "Requested a demo on Tuesday", "", ""],
    ["Brandt & Lowe CPAs", "Mgr., Accounts Payable", "Referral", "", "", ""],
    ["Westfield Auto Glass", "owner", "Trade Show", "Met at the Dallas show, wants pricing", "", ""],
    ["Northgate Staffing", "CEO", "", "Imported from old list", "", ""],
    ["Pelican Bay Marine Repair", "Director of Operations (Interim)", "Paid Search", "", "", ""],
    ["Redbud Home Health", "AP Specialist II", "Webinar", "Asked about bill pay approvals", "", ""],
    ["Stonegate Mortuary", "president & founder", "", "", "", ""],
    ["Ozark Ridge Construction", "Ops mgr", "Partner", "Two sites, needs job costing too", "", ""],
    ["Cobalt Print & Sign", "", "Organic", "Form left blank", "", ""],
    ["Maplewood Family Dentistry", "Office Manager - Billing", "Outbound", "Replied to second email", "", ""],
    ["Clearwater Freight Lines", "COO/CFO", "Referral", "Has a QuickBooks file, no CRM", "", ""],
    ["Hollis Tire & Wheel", "sr. buyer", "Email Campaign", "", "", ""],
    ["Ridgeline Plumbing Co.", "owner-operator", "", "Only one truck, small job", "", ""],
    ["Sunbelt Pool Services", "Bookkeeper (contract)", "Paid Search", "Asked whether a CSV import works", "", ""],
  ],
)

const feedbackTriage = buildSheet(
  "Customer Feedback Triage",
  [
    ["Customer", "text", 210],
    ["Feedback", "text", 340],
    ["Plan", "text", 110],
    ["Feeling", "text", 120],
    ["Priority", "text", 110],
    ["Next Step", "text", 330],
  ],
  [
    ["Dana Whitfield, Whitfield Bakehouse", "The invoice reminders are great, but I still export to Excel every Friday. Can you add a weekly CSV schedule?", "Pro", "", "", ""],
    ["Marisol Ortega, Ortega Plumbing", "Setup took ten minutes. Love it.", "Starter", "", "", ""],
    ["Terrence Blake, Blake Auto Parts", "We were charged twice in March and nobody has replied to my email for a week.", "Business", "", "", ""],
    ["Priya Raman, Raman Dental Lab", "Would be nice to filter by technician. Otherwise it does what we need.", "Free", "", "", ""],
    ["Owen Castellano", "Sync with QuickBooks dropped three invoices yesterday. Please check that.", "Pro", "", "", ""],
    ["Gwen Adeyemi, Adeyemi Tax Prep", "The seasonal template saved us hours in February.", "Business", "", "", ""],
    ["Luis Herrera, Herrera Electric", "Can't tell which rows are mine when the team shares a sheet.", "Starter", "", "", ""],
    ["Beth Lindqvist, Lindqvist Floral", "The mobile view cuts off the last column. Not a big deal.", "Free", "", "", ""],
    ["Samuel Okafor, Okafor Hardware", "We want single sign-on before we roll this out to the second store.", "Business", "", "", ""],
    ["Rosa Delgado, Delgado Cleaning Co.", "Cancelling unless the reminder emails can be turned off per customer.", "Pro", "", "", ""],
    ["Hannah Kim, Kim Orthodontics", "Support answered in under an hour. Thank you.", "Starter", "", "", ""],
    ["Victor Mendes, Mendes Landscape Design", "Exporting big sheets is slow, about a minute for 2,000 rows.", "Pro", "", "", ""],
    ["Anita Shah, Shah Pediatric Therapy", "Not sure which plan includes the automation builder. Can you explain?", "Free", "", "", ""],
  ],
)

export const templates: Template[] = [
  {
    id: "overdue-invoices",
    name: "Overdue QuickBooks Invoices",
    description: "Open invoices past due, with amounts and days overdue, ready to triage.",
    sheet: overdueInvoices,
  },
  {
    id: "hubspot-leads",
    name: "HubSpot Lead Cleanup",
    description: "Inbound leads with messy job titles and missing sources to clean up.",
    sheet: hubspotLeads,
  },
  {
    id: "feedback-triage",
    name: "Customer Feedback Triage",
    description: "Short customer comments by plan, ready to tag and route.",
    sheet: feedbackTriage,
  },
]
