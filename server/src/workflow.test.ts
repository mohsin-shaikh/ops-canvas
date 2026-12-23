import { describe, expect, it } from "vitest"
import { cleanWorkflowMutations, validateWorkflowRequest } from "./workflow.js"
import type { AgentWorkflowRequest, WorkflowMutation, WorkflowNode } from "./workflow-types.js"

const COLUMNS = [
  { key: "customer", label: "Customer", type: "text" as const },
  { key: "invoice_amount", label: "Invoice Amount", type: "currency" as const },
  { key: "notes", label: "Notes", type: "text" as const },
]

const NODES: WorkflowNode[] = [
  { id: "trigger-1", kind: "trigger", label: "Invoice Overdue", x: 0, y: 0 },
  { id: "filter-2", kind: "filter", label: "Filter Amount", x: 300, y: 0, condition: { columnKey: "invoice_amount", op: "gt", value: "5000" } },
  { id: "model-3", kind: "model", label: "Categorize", x: 600, y: 0, prompt: "Categorize.", outputs: ["Category"] },
  { id: "action-4", kind: "action", label: "Send Slack Alert", x: 900, y: 0, operation: "slack" },
]
const EDGES = [
  { from: "trigger-1", to: "filter-2" },
  { from: "filter-2", to: "model-3" },
  { from: "model-3", to: "action-4" },
]

function request(overrides: Partial<AgentWorkflowRequest> = {}): AgentWorkflowRequest {
  return {
    prompt: "Do something",
    workflow: { nodes: NODES, edges: EDGES },
    selectedNodeIds: [],
    columns: COLUMNS,
    ...overrides,
  }
}

function body(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    prompt: "Do something",
    workflow: { nodes: NODES, edges: EDGES },
    selectedNodeIds: [],
    columns: COLUMNS,
    ...overrides,
  }
}

describe("validateWorkflowRequest", () => {
  it("accepts a well-formed request", () => {
    const parsed = validateWorkflowRequest(body({ selectedNodeIds: ["filter-2"] }))
    expect(parsed).toEqual(request({ selectedNodeIds: ["filter-2"] }))
  })

  it("rejects a non-object body and an empty prompt", () => {
    expect(validateWorkflowRequest([])).toBe("Body must be a JSON object.")
    expect(validateWorkflowRequest(body({ prompt: "  " }))).toBe("prompt must be a non-empty string.")
  })

  it("rejects nodes with a bad id, kind, label or position", () => {
    expect(validateWorkflowRequest(body({ workflow: { nodes: [{ ...NODES[0], id: "" }], edges: [] } }))).toMatch(/id must be a non-empty string/)
    expect(validateWorkflowRequest(body({ workflow: { nodes: [{ ...NODES[0], kind: "loop" }], edges: [] } }))).toMatch(/kind must be one of/)
    expect(validateWorkflowRequest(body({ workflow: { nodes: [{ ...NODES[0], label: 3 }], edges: [] } }))).toMatch(/label must be a string/)
    expect(validateWorkflowRequest(body({ workflow: { nodes: [{ ...NODES[0], x: "0" }], edges: [] } }))).toMatch(/finite numbers/)
  })

  it("rejects duplicate node ids", () => {
    const result = validateWorkflowRequest(body({ workflow: { nodes: [NODES[0], NODES[0]], edges: [] } }))
    expect(result).toMatch(/used by more than one step/)
  })

  it("rejects bad optional fields", () => {
    const bad = { ...NODES[1], condition: { columnKey: "x", op: "bigger", value: "1" } }
    expect(validateWorkflowRequest(body({ workflow: { nodes: [bad], edges: [] } }))).toMatch(/op must be one of/)
    const outputs = { ...NODES[2], outputs: [1] }
    expect(validateWorkflowRequest(body({ workflow: { nodes: [outputs], edges: [] } }))).toMatch(/outputs must be an array/)
  })

  it("rejects edges to steps that don't exist", () => {
    const result = validateWorkflowRequest(body({ workflow: { nodes: NODES, edges: [{ from: "trigger-1", to: "ghost" }] } }))
    expect(result).toMatch(/isn't in the workflow/)
  })

  it("requires selectedNodeIds and columns", () => {
    expect(validateWorkflowRequest(body({ selectedNodeIds: "filter-2" }))).toBe("selectedNodeIds must be an array of strings.")
    expect(validateWorkflowRequest(body({ columns: undefined }))).toBe("columns must be an array.")
    expect(validateWorkflowRequest(body({ columns: [{ key: "a" }] }))).toMatch(/columns\[0\]/)
  })

  it("caps the node and edge counts", () => {
    const many = Array.from({ length: 201 }, (_, i) => ({ id: `n${i}`, kind: "action", label: "x", x: i, y: 0 }))
    expect(validateWorkflowRequest(body({ workflow: { nodes: many, edges: [] } }))).toMatch(/Too many steps \(201\)/)
    const nodes = [NODES[0]!, NODES[3]!]
    const edges = Array.from({ length: 1001 }, () => ({ from: "trigger-1", to: "action-4" }))
    expect(validateWorkflowRequest(body({ workflow: { nodes, edges } }))).toMatch(/Too many connections \(1001\)/)
  })
})

describe("cleanWorkflowMutations: shape and fields", () => {
  it("returns nothing for output that isn't an array", () => {
    expect(cleanWorkflowMutations({ action: "connect" }, request())).toEqual([])
    expect(cleanWorkflowMutations(null, request())).toEqual([])
  })

  it("drops unknown actions and non-object items", () => {
    expect(cleanWorkflowMutations([null, "connect", { action: "explode" }], request())).toEqual([])
  })

  it("strips fields a node kind doesn't use", () => {
    const out = cleanWorkflowMutations(
      [{ action: "update_node", nodeId: "action-4", patch: { prompt: "nope", condition: { columnKey: "customer", op: "empty", value: "" }, operation: "export" } }],
      request(),
    )
    expect(out).toEqual([{ action: "update_node", nodeId: "action-4", patch: { operation: "export" } }])
  })

  it("trims and clips labels to 80 characters, and drops empty ones", () => {
    const long = `  ${"x".repeat(100)}  `
    const [m] = cleanWorkflowMutations([{ action: "update_node", nodeId: "model-3", patch: { label: long } }], request())
    expect(m).toEqual({ action: "update_node", nodeId: "model-3", patch: { label: "x".repeat(80) } })
    expect(cleanWorkflowMutations([{ action: "update_node", nodeId: "model-3", patch: { label: "   " } }], request())).toEqual([])
  })

  it("clips prompts to 2000 characters and caps outputs at 10", () => {
    const [m] = cleanWorkflowMutations(
      [
        {
          action: "update_node",
          nodeId: "model-3",
          patch: { prompt: "p".repeat(2500), outputs: Array.from({ length: 12 }, (_, i) => `Col ${i}`) },
        },
      ],
      request(),
    )
    const patch = (m as { patch: { prompt: string; outputs: string[] } }).patch
    expect(patch.prompt).toHaveLength(2000)
    expect(patch.outputs).toHaveLength(10)
  })

  it("keeps a condition only on triggers and filters", () => {
    const [m] = cleanWorkflowMutations(
      [{ action: "update_node", nodeId: "trigger-1", patch: { condition: { columnKey: "customer", op: "not_empty", value: "" } } }],
      request(),
    )
    expect(m).toEqual({
      action: "update_node",
      nodeId: "trigger-1",
      patch: { condition: { columnKey: "customer", op: "not_empty", value: "" } },
    })
  })
})

describe("cleanWorkflowMutations: conditions", () => {
  const patchWith = (condition: unknown) =>
    cleanWorkflowMutations([{ action: "update_node", nodeId: "filter-2", patch: { condition } }], request())

  it("maps a column label to its key", () => {
    expect(patchWith({ columnKey: "Invoice Amount", op: "gt", value: "100" })).toEqual([
      { action: "update_node", nodeId: "filter-2", patch: { condition: { columnKey: "invoice_amount", op: "gt", value: "100" } } },
    ])
  })

  it("drops a condition on a column that doesn't exist", () => {
    expect(patchWith({ columnKey: "Revenue", op: "gt", value: "100" })).toEqual([])
  })

  it("rejects an op that isn't known", () => {
    expect(patchWith({ columnKey: "customer", op: "like", value: "x" })).toEqual([])
  })

  it("drops a new filter whose condition can't be used, rather than letting every row through", () => {
    const node = { id: "f", kind: "filter", label: "F", condition: { columnKey: "nope", op: "gt", value: "1" } }
    expect(cleanWorkflowMutations([{ action: "add_node", node, before: "action-4" }], request())).toEqual([])
  })

  it("strips $ and commas from numeric values", () => {
    expect(patchWith({ columnKey: "invoice_amount", op: "gte", value: "$10,000" })).toEqual([
      { action: "update_node", nodeId: "filter-2", patch: { condition: { columnKey: "invoice_amount", op: "gte", value: "10000" } } },
    ])
  })

  it("coerces a numeric value to a string", () => {
    const [m] = patchWith({ columnKey: "invoice_amount", op: "lt", value: 250 })
    expect(m).toMatchObject({ patch: { condition: { value: "250" } } })
  })

  it("drops a numeric value that isn't a number", () => {
    expect(patchWith({ columnKey: "invoice_amount", op: "gt", value: "10k" })).toEqual([])
    expect(patchWith({ columnKey: "invoice_amount", op: "gt", value: "" })).toEqual([])
  })

  it("drops an empty value for text comparisons", () => {
    expect(patchWith({ columnKey: "customer", op: "contains", value: "  " })).toEqual([])
  })
})

describe("cleanWorkflowMutations: add_node", () => {
  it("keeps a new node with a fresh id, and an unconnected one needs no edge", () => {
    expect(
      cleanWorkflowMutations(
        [{ action: "add_node", node: { id: "fresh-1", kind: "action", label: "Export", operation: "export" } }],
        request(),
      ),
    ).toEqual([{ action: "add_node", node: { id: "fresh-1", kind: "action", label: "Export", operation: "export" } }])
  })

  it("gives a fresh id when the id is missing or taken, and rewrites later references", () => {
    const out = cleanWorkflowMutations(
      [
        { action: "add_node", node: { id: "action-4", kind: "action", label: "Export", operation: "export" } },
        { action: "connect", from: "model-3", to: "action-4" },
      ],
      request(),
    )
    expect(out[0]).toEqual({
      action: "add_node",
      node: { id: "action-5", kind: "action", label: "Export", operation: "export" },
    })
    expect(out[1]).toEqual({ action: "connect", from: "model-3", to: "action-5" })
  })

  it("assigns a fresh id when the generator gives none", () => {
    const [m] = cleanWorkflowMutations([{ action: "add_node", node: { kind: "action", label: "Flag", operation: "flag" } }], request())
    expect(m).toMatchObject({ node: { id: "action-5", label: "Flag" } })
  })

  it("keeps ids made by an earlier add_node valid for later mutations", () => {
    const out = cleanWorkflowMutations(
      [
        { action: "add_node", node: { id: "x", kind: "action", label: "Flag", operation: "flag" }, after: "model-3" },
        { action: "connect", from: "filter-2", to: "x" },
      ],
      request(),
    )
    expect(out).toHaveLength(2)
    expect(out[1]).toEqual({ action: "connect", from: "filter-2", to: "x" })
  })

  it("drops a before or after that doesn't exist, and keeps the rest", () => {
    const [m] = cleanWorkflowMutations(
      [{ action: "add_node", node: { id: "f", kind: "filter", label: "F", condition: { columnKey: "customer", op: "empty", value: "" } }, before: "ghost", after: "model-3" }],
      request(),
    )
    expect(m).toEqual({
      action: "add_node",
      node: { id: "f", kind: "filter", label: "F", condition: { columnKey: "customer", op: "empty", value: "" } },
      after: "model-3",
    })
  })

  it("drops a before that points at a trigger", () => {
    const [m] = cleanWorkflowMutations([{ action: "add_node", node: { id: "a", kind: "action", label: "A", operation: "flag" }, before: "trigger-1" }], request())
    expect(m).not.toHaveProperty("before")
  })

  it("drops an after for a trigger, since nothing can feed a trigger", () => {
    const [m] = cleanWorkflowMutations([{ action: "add_node", node: { id: "t", kind: "trigger", label: "New row" }, after: "model-3" }], request())
    expect(m).toEqual({ action: "add_node", node: { id: "t", kind: "trigger", label: "New row" } })
  })

  it("splices into the edges that enter a before target", () => {
    const out = cleanWorkflowMutations(
      [
        { action: "add_node", node: { id: "f", kind: "filter", label: "Big", condition: { columnKey: "invoice_amount", op: "gt", value: "10000" } }, before: "action-4" },
        { action: "connect", from: "trigger-1", to: "f" },
      ],
      request(),
    )
    // model-3 -> action-4 is now model-3 -> f -> action-4, so trigger-1 -> f is a fine extra connection.
    expect(out[1]).toEqual({ action: "connect", from: "trigger-1", to: "f" })
    expect(out).toHaveLength(2)
  })

  it("drops a node with no usable label or an unknown kind", () => {
    expect(cleanWorkflowMutations([{ action: "add_node", node: { id: "z", kind: "action", label: " " } }], request())).toEqual([])
    expect(cleanWorkflowMutations([{ action: "add_node", node: { id: "z", kind: "webhook", label: "Hook" } }], request())).toEqual([])
  })
})

describe("cleanWorkflowMutations: connect, disconnect and remove", () => {
  it("keeps a valid connection", () => {
    expect(cleanWorkflowMutations([{ action: "connect", from: "trigger-1", to: "model-3" }], request())).toEqual([
      { action: "connect", from: "trigger-1", to: "model-3" },
    ])
  })

  it("drops self-connections, duplicates and inputs into a trigger", () => {
    const out = cleanWorkflowMutations(
      [
        { action: "connect", from: "model-3", to: "model-3" },
        { action: "connect", from: "filter-2", to: "model-3" },
        { action: "connect", from: "model-3", to: "trigger-1" },
      ],
      request(),
    )
    expect(out).toEqual([])
  })

  it("drops a connection that would make a loop", () => {
    expect(cleanWorkflowMutations([{ action: "connect", from: "action-4", to: "trigger-1" }], request())).toEqual([])
    expect(cleanWorkflowMutations([{ action: "connect", from: "action-4", to: "filter-2" }], request())).toEqual([])
  })

  it("drops a connection to a step that isn't there", () => {
    expect(cleanWorkflowMutations([{ action: "connect", from: "trigger-1", to: "nope" }], request())).toEqual([])
  })

  it("drops a disconnect of an edge that isn't there", () => {
    expect(cleanWorkflowMutations([{ action: "disconnect", from: "trigger-1", to: "action-4" }], request())).toEqual([])
    expect(cleanWorkflowMutations([{ action: "disconnect", from: "filter-2", to: "model-3" }], request())).toEqual([
      { action: "disconnect", from: "filter-2", to: "model-3" },
    ])
  })

  it("joins the steps on either side of a removed step", () => {
    const out = cleanWorkflowMutations(
      [
        { action: "remove_node", nodeId: "filter-2" },
        { action: "connect", from: "trigger-1", to: "model-3" },
      ],
      request(),
    )
    // The removal already joined trigger-1 to model-3, so the explicit connect is a duplicate.
    expect(out).toEqual([{ action: "remove_node", nodeId: "filter-2" }])
  })

  it("drops a remove of a step that is gone", () => {
    expect(
      cleanWorkflowMutations(
        [{ action: "remove_node", nodeId: "action-4" }, { action: "remove_node", nodeId: "action-4" }],
        request(),
      ),
    ).toEqual([{ action: "remove_node", nodeId: "action-4" }])
  })

  it("uses the id a removed step had before it was removed, as missing", () => {
    expect(
      cleanWorkflowMutations(
        [{ action: "remove_node", nodeId: "action-4" }, { action: "connect", from: "model-3", to: "action-4" }],
        request(),
      ),
    ).toEqual([{ action: "remove_node", nodeId: "action-4" }])
  })
})

describe("cleanWorkflowMutations: update_node", () => {
  it("drops a patch that changes nothing", () => {
    expect(cleanWorkflowMutations([{ action: "update_node", nodeId: "action-4", patch: { label: "Send Slack Alert", operation: "slack" } }], request())).toEqual([])
  })

  it("keeps only the fields that change", () => {
    expect(cleanWorkflowMutations([{ action: "update_node", nodeId: "action-4", patch: { label: "Send Slack Alert", operation: "export" } }], request())).toEqual([
      { action: "update_node", nodeId: "action-4", patch: { operation: "export" } },
    ])
  })

  it("drops a patch for a step that doesn't exist", () => {
    expect(cleanWorkflowMutations([{ action: "update_node", nodeId: "ghost", patch: { label: "x" } }], request())).toEqual([])
  })

  it("applies an earlier update before a later one compares against it", () => {
    const out = cleanWorkflowMutations(
      [
        { action: "update_node", nodeId: "action-4", patch: { label: "Notify" } },
        { action: "update_node", nodeId: "action-4", patch: { label: "Notify" } },
      ],
      request(),
    )
    expect(out).toEqual([{ action: "update_node", nodeId: "action-4", patch: { label: "Notify" } }])
  })

  it("follows a generator id that was renamed by add_node", () => {
    const out = cleanWorkflowMutations(
      [
        { action: "add_node", node: { id: "model-3", kind: "action", label: "Flag", operation: "flag" } },
        { action: "update_node", nodeId: "model-3", patch: { label: "Flag now" } },
      ],
      request(),
    )
    expect(out[1]).toEqual({ action: "update_node", nodeId: "action-5", patch: { label: "Flag now" } })
  })
})

describe("cleanWorkflowMutations: whole list", () => {
  it("cleans a realistic mixed list in order", () => {
    const raw: unknown[] = [
      { action: "add_node", node: { id: "filter-5", kind: "filter", label: "Filter Amount > $10,000", condition: { columnKey: "Invoice Amount", op: "gt", value: "$10,000" } }, before: "action-4" },
      { action: "connect", from: "trigger-1", to: "filter-5" },
      { action: "connect", from: "ghost", to: "model-3" },
      { action: "explode" },
    ]
    const out: WorkflowMutation[] = cleanWorkflowMutations(raw, request())
    expect(out).toEqual([
      {
        action: "add_node",
        node: { id: "filter-5", kind: "filter", label: "Filter Amount > $10,000", condition: { columnKey: "invoice_amount", op: "gt", value: "10000" } },
        before: "action-4",
      },
      { action: "connect", from: "trigger-1", to: "filter-5" },
    ])
  })
})
