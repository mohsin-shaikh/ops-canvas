import { afterEach, describe, expect, it, vi } from "vitest"
import { createApp } from "./app.js"
import type { Generate } from "./generate.js"
import { RequestError } from "./timeline.js"
import type { GenerateWorkflow } from "./workflow.js"
import type { AgentWorkflowRequest, WorkflowMutation } from "./workflow-types.js"

const STARTER = {
  nodes: [
    { id: "trigger-1", kind: "trigger", label: "Invoice Overdue > 30 Days", x: 0, y: 0 },
    { id: "filter-2", kind: "filter", label: "Filter Amount > $5,000", x: 296, y: 0, condition: { columnKey: "invoice_amount", op: "gt", value: "5000" } },
    { id: "model-3", kind: "model", label: "Categorize & Draft Follow-Up", x: 592, y: 0, prompt: "Categorize.", outputs: ["Category"] },
    { id: "action-4", kind: "action", label: "Send Slack Alert", x: 888, y: 0, operation: "slack" },
  ],
  edges: [
    { from: "trigger-1", to: "filter-2" },
    { from: "filter-2", to: "model-3" },
    { from: "model-3", to: "action-4" },
  ],
}

const COLUMNS = [
  { key: "customer", label: "Customer", type: "text" },
  { key: "invoice_amount", label: "Invoice Amount", type: "currency" },
  { key: "category", label: "Category", type: "text" },
]

function body(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { prompt: "Connect Summarize to Export Summary", workflow: STARTER, selectedNodeIds: [], columns: COLUMNS, ...overrides }
}

async function post(app: ReturnType<typeof createApp>, payload: unknown, init: RequestInit = {}): Promise<Response> {
  return app.request("/api/agent-workflow", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof payload === "string" ? payload : JSON.stringify(payload),
    ...init,
  })
}

const noFill: Generate = async function* () {}

function fakeWorkflow(mutations: unknown[]): GenerateWorkflow {
  return async () => mutations as WorkflowMutation[]
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("POST /api/agent-workflow: requests", () => {
  it("rejects a body that isn't JSON", async () => {
    const res = await post(createApp(noFill), "{not json")
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: "Request body must be valid JSON." })
  })

  it("rejects an invalid request with a readable message", async () => {
    const res = await post(createApp(noFill), body({ prompt: "" }))
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: "prompt must be a non-empty string." })
  })

  it("passes the parsed request and an AbortSignal to the generator", async () => {
    const seen: { req?: AgentWorkflowRequest; signal?: AbortSignal } = {}
    const app = createApp(noFill, undefined, async (req, signal) => {
      seen.req = req
      seen.signal = signal
      return []
    })
    const res = await post(app, body({ selectedNodeIds: ["filter-2"] }))
    expect(res.status).toBe(200)
    expect(seen.req?.selectedNodeIds).toEqual(["filter-2"])
    expect(seen.req?.columns).toEqual(COLUMNS)
    expect(seen.signal).toBeInstanceOf(AbortSignal)
  })
})

describe("POST /api/agent-workflow: replies", () => {
  it("replies with the cleaned mutations", async () => {
    const app = createApp(noFill, undefined, fakeWorkflow([
      { action: "connect", from: "model-3", to: "action-4" },
      { action: "connect", from: "action-4", to: "trigger-1" },
      { action: "remove_node", nodeId: "ghost" },
    ]))
    const res = await post(app, body())
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual([])
  })

  it("replies with an empty array when the generator returns something that isn't a list", async () => {
    const res = await post(createApp(noFill, undefined, fakeWorkflow("nope" as unknown as unknown[])), body())
    expect(await res.json()).toEqual([])
  })

  it("answers a RequestError from the generator with 400 and its message", async () => {
    const app = createApp(noFill, undefined, async () => {
      throw new RequestError("No step matches \"Zapier\".")
    })
    const res = await post(app, body())
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: 'No step matches "Zapier".' })
  })

  it("answers any other failure with 502 and logs it", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {})
    const app = createApp(noFill, undefined, async () => {
      throw new Error("provider down")
    })
    const res = await post(app, body())
    expect(res.status).toBe(502)
    expect(await res.json()).toEqual({ error: "Agent workflow failed: provider down" })
    expect(consoleError).toHaveBeenCalled()
  })

  it("answers 408 when the client disconnects while the generator runs", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    let started!: () => void
    const ready = new Promise<void>((resolve) => (started = resolve))
    const app = createApp(noFill, undefined, async (_req, signal) => {
      started()
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }))
      throw new Error("aborted")
    })
    const client = new AbortController()
    const pending = post(app, body(), { signal: client.signal })
    await ready
    client.abort()
    const res = await pending
    expect(res.status).toBe(408)
    expect(await res.json()).toEqual({ error: "Request was cancelled." })
  })
})

describe("POST /api/agent-workflow: the plan's commands through the default mock", () => {
  it("adds the filter before the Slack alert", async () => {
    const res = await post(createApp(noFill), body({ prompt: "Add a filter for amounts over $10,000 before the Slack alert" }))
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual([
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

  it("connects Summarize to Export Summary on the starter flow", async () => {
    const res = await post(createApp(noFill), body({ prompt: "Connect Summarize to Export Summary" }))
    expect(res.status).toBe(200)
    const mutations = (await res.json()) as WorkflowMutation[]
    expect(mutations.map((m) => m.action)).toEqual(["add_node", "connect", "add_node", "connect"])
    expect(mutations[1]).toEqual({ action: "connect", from: "model-3", to: "model-5" })
    expect(mutations[3]).toEqual({ action: "connect", from: "model-5", to: "action-5" })
  })

  it("answers an unknown command with 400 and the examples", async () => {
    const res = await post(createApp(noFill), body({ prompt: "Make it pretty" }))
    expect(res.status).toBe(400)
    expect(((await res.json()) as { error: string }).error).toContain("Add a filter for amounts over $10,000")
  })
})
