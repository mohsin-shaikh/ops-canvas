import { describe, expect, it } from "vitest"
import { RequestError } from "./timeline.js"
import { mockGenerateWorkflow, UNRECOGNIZED_WORKFLOW_COMMAND } from "./workflow-mock.js"
import type { AgentWorkflowRequest, Workflow, WorkflowMutation } from "./workflow-types.js"

/** The starter flow: Trigger -> filter -> model -> action, as client starterFlow builds it. */
const STARTER: Workflow = {
  nodes: [
    { id: "trigger-1", kind: "trigger", label: "Invoice Overdue > 30 Days", x: 0, y: 0, condition: { columnKey: "days_overdue", op: "gt", value: "30" } },
    { id: "filter-2", kind: "filter", label: "Filter Amount > $5,000", x: 296, y: 0, condition: { columnKey: "invoice_amount", op: "gt", value: "5000" } },
    { id: "model-3", kind: "model", label: "Categorize & Draft Follow-Up", x: 592, y: 0, prompt: "Categorize each row and draft a short, specific next step.", outputs: ["Category"] },
    { id: "action-4", kind: "action", label: "Send Slack Alert", x: 888, y: 0, operation: "slack" },
  ],
  edges: [
    { from: "trigger-1", to: "filter-2" },
    { from: "filter-2", to: "model-3" },
    { from: "model-3", to: "action-4" },
  ],
}

const COLUMNS = [
  { key: "customer", label: "Customer", type: "text" as const },
  { key: "invoice_amount", label: "Invoice Amount", type: "currency" as const },
  { key: "days_overdue", label: "Days Overdue", type: "number" as const },
  { key: "source", label: "Source", type: "text" as const },
  { key: "plan", label: "Plan", type: "text" as const },
  { key: "notes", label: "Notes", type: "text" as const },
  { key: "category", label: "Category", type: "text" as const },
]

function run(prompt: string, overrides: Partial<AgentWorkflowRequest> = {}): Promise<WorkflowMutation[]> {
  return mockGenerateWorkflow(
    { prompt, workflow: STARTER, selectedNodeIds: [], columns: COLUMNS, ...overrides },
    new AbortController().signal,
  )
}

/** The condition-less label and the condition of the single added filter. */
async function addedFilter(prompt: string, overrides: Partial<AgentWorkflowRequest> = {}) {
  const [mutation] = await run(prompt, overrides)
  if (mutation?.action !== "add_node") throw new Error("expected add_node")
  return mutation
}

describe("mockGenerateWorkflow: the plan commands", () => {
  it("adds a filter before the Slack alert with the amount condition", async () => {
    expect(await run("Add a filter for amounts over $10,000 before the Slack alert")).toEqual([
      {
        action: "add_node",
        node: {
          id: "filter-5",
          kind: "filter",
          label: "Filter Amount > $10,000",
          condition: { columnKey: "invoice_amount", op: "gt", value: "10000" },
        },
        before: "action-4",
      },
    ])
  })

  it("connects Summarize to a new Export Summary, attaching Summarize to the flow", async () => {
    expect(await run("Connect Summarize to Export Summary")).toEqual([
      {
        action: "add_node",
        node: {
          id: "model-5",
          kind: "model",
          label: "Summarize",
          prompt: expect.any(String),
          outputs: ["Summary"],
        },
      },
      { action: "connect", from: "model-3", to: "model-5" },
      { action: "add_node", node: { id: "action-5", kind: "action", label: "Export Summary", operation: "export" } },
      { action: "connect", from: "model-5", to: "action-5" },
    ])
  })
})

describe("mockGenerateWorkflow: adding filters", () => {
  it("reads 'after X' as the position", async () => {
    const m = await addedFilter("Add a filter for amounts over 10k after the Trigger")
    expect(m).toMatchObject({ after: "trigger-1", node: { label: "Filter Amount > $10,000" } })
  })

  it("reads under, below and less than as lt", async () => {
    for (const phrase of ["under $200", "below $200", "less than $200"]) {
      const m = await addedFilter(`Add a filter for amounts ${phrase} before the Slack alert`)
      expect(m.node.condition).toEqual({ columnKey: "invoice_amount", op: "lt", value: "200" })
      expect(m.node.label).toBe("Filter Amount < $200")
    }
  })

  it("reads at least and at most", async () => {
    const least = await addedFilter("Add a filter for amounts at least $1,500 before the Slack alert")
    expect(least.node.condition).toEqual({ columnKey: "invoice_amount", op: "gte", value: "1500" })
    expect(least.node.label).toBe("Filter Amount ≥ $1,500")
    const most = await addedFilter("Add a filter for amounts at most 900 before the Slack alert")
    expect(most.node.condition).toEqual({ columnKey: "invoice_amount", op: "lte", value: "900" })
  })

  it("reads 'where Source is Referral' as eq on the named column", async () => {
    const m = await addedFilter("Add a filter where Source is Referral before the Slack alert")
    expect(m.node).toMatchObject({
      label: "Filter Source is Referral",
      condition: { columnKey: "source", op: "eq", value: "Referral" },
    })
  })

  it("reads 'Plan contains Pro' as contains", async () => {
    const m = await addedFilter("Add a filter where Plan contains Pro before the Slack alert")
    expect(m.node.condition).toEqual({ columnKey: "plan", op: "contains", value: "Pro" })
    expect(m.node.label).toBe("Filter Plan contains Pro")
  })

  it("reads 'Notes is empty' and 'is not empty'", async () => {
    const empty = await addedFilter("Add a filter where Notes is empty before the Slack alert")
    expect(empty.node.condition).toEqual({ columnKey: "notes", op: "empty", value: "" })
    const filled = await addedFilter("Add a filter where Notes is not empty before the Slack alert")
    expect(filled.node.condition).toEqual({ columnKey: "notes", op: "not_empty", value: "" })
  })

  it("matches a column by plural label words", async () => {
    const m = await addedFilter("Add a filter for days overdue over 45")
    expect(m.node.condition).toEqual({ columnKey: "days_overdue", op: "gt", value: "45" })
    expect(m.node.label).toBe("Filter Days Overdue > 45")
  })

  it("falls back to the amount column for money when no column is named", async () => {
    const m = await addedFilter("Add a filter for anything over $2,000")
    expect(m.node.condition).toEqual({ columnKey: "invoice_amount", op: "gt", value: "2000" })
  })

  it("lists the columns when no column fits", async () => {
    const columns = COLUMNS.filter((c) => c.type !== "currency")
    await expect(run("Add a filter for anything over 2000", { columns })).rejects.toThrow(RequestError)
    await expect(run("Add a filter for anything over 2000", { columns })).rejects.toThrow(/Customer/)
  })

  it("rejects a filter it can't read", async () => {
    await expect(run("Add a filter for Referral leads")).rejects.toThrow(RequestError)
  })

  it("splices in after the selected step when exactly one is selected", async () => {
    const m = await addedFilter("Add a filter for amounts over $10,000", { selectedNodeIds: ["model-3"] })
    expect(m).toMatchObject({ after: "model-3" })
    expect(m.before).toBeUndefined()
  })

  it("goes before the closing action when nothing is selected", async () => {
    const m = await addedFilter("Add a filter for amounts over $10,000", { selectedNodeIds: ["model-3", "filter-2"] })
    expect(m).toMatchObject({ before: "action-4" })
  })

  it("adds at the end when asked", async () => {
    const m = await addedFilter("Add a filter for amounts over $10,000 at the end", { selectedNodeIds: ["filter-2"] })
    expect(m).toMatchObject({ after: "action-4" })
  })
})

describe("mockGenerateWorkflow: adding model, action and trigger steps", () => {
  it("adds a Slack alert after Categorize", async () => {
    const [m] = await run("Add a Slack alert after Categorize")
    expect(m).toMatchObject({
      action: "add_node",
      node: { id: "action-5", kind: "action", label: "Slack Alert", operation: "slack" },
      after: "model-3",
    })
  })

  it("adds an export at the end", async () => {
    const [m] = await run("Add an export at the end")
    expect(m).toMatchObject({ action: "add_node", node: { kind: "action", operation: "export" }, after: "action-4" })
  })

  it("adds a flag step from a plain phrase", async () => {
    const [m] = await run("Add a step to flag for review")
    expect(m).toMatchObject({ node: { kind: "action", operation: "flag", label: "Flag for Review" } })
  })

  it("adds a summarizing model step with the Summary output", async () => {
    const [m] = await run("Add a model step that summarizes the notes")
    expect(m).toMatchObject({
      node: { kind: "model", label: "Summarize Notes", outputs: ["Summary"] },
      before: "action-4",
    })
  })

  it("keeps the named kind when the position mentions another one", async () => {
    const [m] = await run("add a model step that drafts a polite email before the slack alert")
    expect(m).toMatchObject({ node: { kind: "model", label: "Draft a Polite Email" }, before: "action-4" })
  })

  it("understands flagging and keeping as steps", async () => {
    const [after] = await run("Add a step that flags rows for review after categorize")
    expect(after).toMatchObject({ node: { operation: "flag", label: "Flag Rows for Review" }, after: "model-3" })
    const [before] = await run("flag them for review before the slack alert")
    expect(before).toMatchObject({ node: { operation: "flag" }, before: "action-4" })
    const [keep] = await run("only keep invoices above 10k")
    expect(keep).toMatchObject({ node: { kind: "filter", condition: { op: "gt", value: "10000" } } })
  })

  it("replaces a step in place", async () => {
    expect(await run("replace the slack alert with an export")).toMatchObject([
      { action: "add_node", node: { operation: "export" }, after: "action-4" },
      { action: "remove_node", nodeId: "action-4" },
    ])
  })

  it("explains a connection that would loop", async () => {
    await expect(run("connect the slack alert to the filter")).rejects.toThrow(/loop/)
  })

  it("adds a trigger with no input", async () => {
    const [m] = await run("Add a trigger for new invoices", { selectedNodeIds: ["model-3"] })
    expect(m).toMatchObject({ node: { kind: "trigger", label: "New Invoices" } })
    expect(m).not.toHaveProperty("after")
    expect(m).not.toHaveProperty("before")
  })

  it("a trigger can take a before", async () => {
    const [m] = await run("Add a trigger before the Amount filter")
    expect(m).toMatchObject({ node: { kind: "trigger" } })
  })

  it("rejects an add with no step kind", async () => {
    await expect(run("Add something useful")).rejects.toThrow(UNRECOGNIZED_WORKFLOW_COMMAND)
  })

  it("errors when the position names no step, listing the steps", async () => {
    await expect(run("Add an export after the Zapier step")).rejects.toThrow(/Steps: "Invoice Overdue > 30 Days"/)
  })
})

describe("mockGenerateWorkflow: connect and disconnect", () => {
  it("connects two existing steps", async () => {
    expect(await run("Connect the filter to the Slack alert")).toEqual([
      { action: "connect", from: "filter-2", to: "action-4" },
    ])
  })

  it("creates a missing action target and connects to it", async () => {
    const mutations = await run("Connect Categorize to Flag for Review")
    expect(mutations.at(-1)).toEqual({ action: "connect", from: "model-3", to: "action-5" })
    expect(mutations.find((m) => m.action === "add_node")).toMatchObject({
      node: { label: "Flag for Review", operation: "flag" },
    })
  })

  it("does not match 'Export Summary' to a step called Summarize", async () => {
    const workflow: Workflow = {
      nodes: [...STARTER.nodes, { id: "model-5", kind: "model", label: "Summarize", x: 0, y: 200, prompt: "x" }],
      edges: STARTER.edges,
    }
    const mutations = await run("Connect Summarize to Export Summary", { workflow })
    expect(mutations.find((m) => m.action === "add_node" && m.node.label === "Export Summary")).toBeDefined()
    expect(mutations.some((m) => m.action === "connect" && m.to === "model-5")).toBe(false)
  })

  it("reports an existing connection instead of repeating it", async () => {
    await expect(run("Connect Categorize to Slack alert")).rejects.toThrow(/already connected/)
  })

  it("disconnects steps that are connected", async () => {
    expect(await run("Disconnect the Categorize step from the Slack alert")).toEqual([
      { action: "disconnect", from: "model-3", to: "action-4" },
    ])
  })

  it("says so when the steps are not connected", async () => {
    await expect(run("Disconnect the trigger from the Slack alert")).rejects.toThrow(/isn't connected/)
  })
})

describe("mockGenerateWorkflow: remove, rename, prompt and thresholds", () => {
  it("removes the only filter", async () => {
    expect(await run("Remove the filter")).toEqual([{ action: "remove_node", nodeId: "filter-2" }])
    expect(await run("Delete the Slack alert")).toEqual([{ action: "remove_node", nodeId: "action-4" }])
  })

  it("uses the selected filter when 'the filter' is ambiguous", async () => {
    const workflow: Workflow = {
      nodes: [...STARTER.nodes, { id: "filter-9", kind: "filter", label: "Skip Free Plan", x: 0, y: 200, condition: { columnKey: "plan", op: "neq", value: "Free" } }],
      edges: STARTER.edges,
    }
    expect(await run("Remove the filter", { workflow, selectedNodeIds: ["filter-9"] })).toEqual([
      { action: "remove_node", nodeId: "filter-9" },
    ])
  })

  it("names the candidates when 'the filter' is ambiguous and none is selected", async () => {
    const workflow: Workflow = {
      nodes: [...STARTER.nodes, { id: "filter-9", kind: "filter", label: "Skip Free Plan", x: 0, y: 200 }],
      edges: STARTER.edges,
    }
    await expect(run("Remove the filter", { workflow })).rejects.toThrow(/"Filter Amount > \$5,000", "Skip Free Plan"/)
  })

  it("renames a step", async () => {
    expect(await run("Rename the Slack alert to Notify Finance")).toEqual([
      { action: "update_node", nodeId: "action-4", patch: { label: "Notify Finance" } },
    ])
  })

  it("changes a model prompt", async () => {
    expect(await run("Change the prompt of Categorize to Write one line per row.")).toEqual([
      { action: "update_node", nodeId: "model-3", patch: { prompt: "Write one line per row" } },
    ])
  })

  it("refuses to set a prompt on a non-model step", async () => {
    await expect(run("Change the prompt of the Slack alert to Hello")).rejects.toThrow(/isn't a model step/)
  })

  it("changes the filter threshold and updates the stale label", async () => {
    expect(await run("Change the filter to over $2,500")).toEqual([
      {
        action: "update_node",
        nodeId: "filter-2",
        patch: {
          condition: { columnKey: "invoice_amount", op: "gt", value: "2500" },
          label: "Filter Amount > $2,500",
        },
      },
    ])
  })

  it("sets the amount threshold with a plain number and keeps the operator", async () => {
    const [m] = await run("Set the amount threshold to 2500")
    expect(m).toEqual({
      action: "update_node",
      nodeId: "filter-2",
      patch: { condition: { columnKey: "invoice_amount", op: "gt", value: "2500" }, label: "Filter Amount > $2,500" },
    })
  })

  it("keeps a label that the user named themselves", async () => {
    const workflow: Workflow = {
      nodes: STARTER.nodes.map((n) => (n.id === "filter-2" ? { ...n, label: "Big invoices" } : n)),
      edges: STARTER.edges,
    }
    const [m] = await run("Change the filter to 2500", { workflow })
    expect(m).toEqual({
      action: "update_node",
      nodeId: "filter-2",
      patch: { condition: { columnKey: "invoice_amount", op: "gt", value: "2500" } },
    })
  })

  it("says when the threshold is already set", async () => {
    await expect(run("Set the amount threshold to 5000")).rejects.toThrow(/already uses that threshold/)
  })

  it("refuses a threshold on a step that isn't a filter", async () => {
    await expect(run("Change the Slack alert to 500")).rejects.toThrow(/isn't a filter/)
  })

  it("lists the steps when a name matches none", async () => {
    await expect(run("Rename the Zapier step to Hook")).rejects.toThrow(/No step matches "Zapier step".*Steps:/)
  })
})

describe("mockGenerateWorkflow: fallback", () => {
  it("answers anything else with the examples", async () => {
    await expect(run("Make it pretty")).rejects.toThrow(UNRECOGNIZED_WORKFLOW_COMMAND)
    await expect(run("Make it pretty")).rejects.toBeInstanceOf(RequestError)
  })
})
