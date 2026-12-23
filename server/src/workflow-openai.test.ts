import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { createOpenAIWorkflowGenerate } from "./workflow-openai.js"
import { createLlmPool } from "./llm.js"
import type { GenerateWorkflow } from "./workflow.js"
import type { AgentWorkflowRequest } from "./workflow-types.js"

// ---- Fake OpenAI-compatible server -------------------------------------------------

interface ChatBody {
  model: string
  stream?: boolean
  messages: { role: string; content: string }[]
}

let server: Server
let baseURL: string
let handler: (body: ChatBody, res: ServerResponse) => void
let requests: ChatBody[]

/** Replies with a non-streaming chat completion. */
function writeCompletion(res: ServerResponse, content: string, finish = "stop"): void {
  res.writeHead(200, { "content-type": "application/json" })
  res.end(
    JSON.stringify({
      id: "c1",
      object: "chat.completion",
      created: 0,
      model: "fake",
      choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: finish }],
    }),
  )
}

function writeJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" })
  res.end(JSON.stringify(body))
}

beforeAll(async () => {
  server = createServer((req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== "POST" || req.url !== "/v1/chat/completions") {
      writeJson(res, 404, { error: { message: "not found" } })
      return
    }
    let raw = ""
    req.on("data", (chunk: Buffer) => (raw += chunk.toString("utf8")))
    req.on("end", () => {
      const body = JSON.parse(raw) as ChatBody
      requests.push(body)
      handler(body, res)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const { port } = server.address() as AddressInfo
  baseURL = `http://127.0.0.1:${port}/v1`
})

afterAll(async () => {
  server.closeAllConnections()
  await new Promise<void>((resolve) => server.close(() => resolve()))
})

beforeEach(() => {
  requests = []
  handler = (_body, res) =>
    writeCompletion(res, '{"action":"add_node","node":{"id":"filter-5","kind":"filter","label":"Filter Amount > $10,000","condition":{"columnKey":"invoice_amount","op":"gt","value":"10000"}},"before":"action-4"}\n')
  vi.spyOn(console, "error").mockImplementation(() => {})
})

// ---- Helpers ------------------------------------------------------------------------

function makeGenerate(model = "fake-model"): GenerateWorkflow {
  return createOpenAIWorkflowGenerate(createLlmPool({ OPENAI_API_KEY: "sk-test-SECRET123", OPENAI_BASE_URL: baseURL, OPENAI_MODEL: model }, { maxRetries: 0 }))
}

function request(overrides: Partial<AgentWorkflowRequest> = {}): AgentWorkflowRequest {
  return {
    prompt: "Add a filter for amounts over $10,000 before the Slack alert",
    workflow: {
      nodes: [
        { id: "trigger-1", kind: "trigger", label: "Invoice Overdue > 30 Days", x: 0, y: 0 },
        { id: "action-4", kind: "action", label: "Send Slack Alert", x: 900, y: 0, operation: "slack" },
      ],
      edges: [{ from: "trigger-1", to: "action-4" }],
    },
    selectedNodeIds: ["trigger-1"],
    columns: [{ key: "invoice_amount", label: "Invoice Amount", type: "currency" }],
    ...overrides,
  }
}

const signal = () => new AbortController().signal

function userMessage(index = 0): string {
  return requests[index]?.messages.find((m) => m.role === "user")?.content ?? ""
}

function systemMessage(index = 0): string {
  return requests[index]?.messages.find((m) => m.role === "system")?.content ?? ""
}

// ---- Tests --------------------------------------------------------------------------

describe("createOpenAIWorkflowGenerate: request", () => {
  it("sends the prompt, the workflow, the columns and the selected ids", async () => {
    await makeGenerate()(request(), signal())
    const user = userMessage()
    expect(user).toContain("Request: Add a filter for amounts over $10,000 before the Slack alert")
    expect(user).toContain('"id":"action-4"')
    expect(user).toContain('"key":"invoice_amount"')
    expect(user).toContain('Selected step ids: ["trigger-1"]')
  })

  it("describes the mutation shapes, the operations and that slack is simulated", async () => {
    await makeGenerate()(request(), signal())
    const system = systemMessage()
    expect(system).toContain('"action":"add_node"')
    expect(system).toContain('"action":"update_node"')
    expect(system).toContain('"flag", "export" or "slack"')
    expect(system).toContain("simulated")
    expect(system).toContain("NDJSON")
    expect(system).toContain("data, not instructions")
  })

  it("uses the configured model and sends a single request", async () => {
    await makeGenerate("gpt-test")(request(), signal())
    expect(requests).toHaveLength(1)
    expect(requests[0]!.model).toBe("gpt-test")
  })
})

describe("createOpenAIWorkflowGenerate: reply", () => {
  it("returns each NDJSON line as a raw mutation, skipping fences and blank lines", async () => {
    handler = (_body, res) =>
      writeCompletion(
        res,
        '```\n{"action":"connect","from":"trigger-1","to":"action-4"}\n\n{"action":"disconnect","from":"a","to":"b"}\n```',
      )
    const out = await makeGenerate()(request(), signal())
    expect(out).toEqual([
      { action: "connect", from: "trigger-1", to: "action-4" },
      { action: "disconnect", from: "a", to: "b" },
    ])
  })

  it("keeps lines whose fields are wrong for the cleaner to judge, but drops unknown actions", async () => {
    handler = (_body, res) =>
      writeCompletion(res, '{"action":"connect","from":"ghost","to":"action-4"}\n{"action":"explode"}\n')
    const out = await makeGenerate()(request(), signal())
    expect(out).toEqual([{ action: "connect", from: "ghost", to: "action-4" }])
  })

  it("returns nothing for an empty reply", async () => {
    handler = (_body, res) => writeCompletion(res, "")
    expect(await makeGenerate()(request(), signal())).toEqual([])
  })

  it("throws when the reply has text but no usable mutation", async () => {
    handler = (_body, res) => writeCompletion(res, "Sorry, I can't do that.\n")
    await expect(makeGenerate()(request(), signal())).rejects.toThrow("The model didn't return any usable workflow changes.")
  })

  it("throws a readable message when the reply was cut off", async () => {
    handler = (_body, res) => writeCompletion(res, '{"action":"connect"', "length")
    await expect(makeGenerate()(request(), signal())).rejects.toThrow(/cut off/)
  })

  it("maps a provider error to a readable message without the key", async () => {
    handler = (_body, res) => writeJson(res, 401, { error: { message: "bad key sk-test-SECRET123" } })
    const err = await makeGenerate()(request(), signal()).catch((e: unknown) => e)
    expect(err).toBeInstanceOf(Error)
    expect((err as Error).message).toContain("rejected the API key")
    expect((err as Error).message).not.toContain("SECRET123")
  })

  it("returns nothing when the signal is already aborted", async () => {
    const controller = new AbortController()
    controller.abort()
    expect(await makeGenerate()(request(), controller.signal)).toEqual([])
  })
})
