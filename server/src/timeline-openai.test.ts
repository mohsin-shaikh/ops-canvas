import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { createOpenAITimelineGenerate } from "./timeline-openai.js"
import { createLlmPool } from "./llm.js"
import { cleanTimelineUpdates, type GenerateTimeline } from "./timeline.js"
import type { AgentTimelineRequest, TimelineUpdate } from "./types.js"

// ---- Fake OpenAI-compatible server -------------------------------------------------

interface ChatBody {
  model: string
  stream?: boolean
  messages: { role: string; content: string }[]
}

type Handler = (body: ChatBody, res: ServerResponse) => void

let server: Server
let baseURL: string
let handler: Handler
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
  // Default: say Thursday's row goes to Thursday 2026-12-24 and nothing else.
  handler = (_body, res) => writeCompletion(res, '{"rowId":"r1","scheduledDate":"2026-12-24"}\n')
  vi.spyOn(console, "error").mockImplementation(() => {})
})

// ---- Helpers ------------------------------------------------------------------------

const TODAY = "2026-12-23" // Wednesday

function makeGenerate(model = "fake-model"): GenerateTimeline {
  return createOpenAITimelineGenerate(createLlmPool({ OPENAI_API_KEY: "sk-test-SECRET123", OPENAI_BASE_URL: baseURL, OPENAI_MODEL: model }, { maxRetries: 0 }))
}

function rowsOf(n: number): AgentTimelineRequest["rows"] {
  return Array.from({ length: n }, (_, i) => ({
    id: `r${i + 1}`,
    cells: { customer: `Customer ${i + 1}`, category: "Late" },
    scheduledDate: TODAY,
    durationHours: 4,
  }))
}

function request(overrides: Partial<AgentTimelineRequest> = {}): AgentTimelineRequest {
  return {
    prompt: "Push all overdue follow-ups from today to Thursday",
    today: TODAY,
    rows: rowsOf(2),
    targetRowIds: ["r1", "r2"],
    columns: [
      { key: "customer", label: "Customer", type: "text" },
      { key: "category", label: "Category", type: "text" },
    ],
    ...overrides,
  }
}

const signal = () => new AbortController().signal

function userMessage(index = 0): string {
  return requests[index]?.messages.find((m) => m.role === "user")?.content ?? ""
}

// ---- Tests --------------------------------------------------------------------------

describe("createOpenAITimelineGenerate: request", () => {
  it("sends today with its weekday, and a table of the next 10 working days", async () => {
    await makeGenerate()(request(), signal())
    const user = userMessage()
    expect(user).toContain("Today: 2026-12-23 (Wednesday)")
    expect(user).toContain("Thursday 2026-12-24")
    expect(user).toContain("Monday 2026-12-28")
    const table = user.split("\n").filter((line) => /^(Monday|Tuesday|Wednesday|Thursday|Friday) \d{4}-\d{2}-\d{2}$/.test(line))
    expect(table).toHaveLength(10)
    expect(table[0]).toBe("Wednesday 2026-12-23")
    expect(table[9]).toBe("Tuesday 2027-01-05")
  })

  it("sends the instruction, the columns and only the target rows", async () => {
    await makeGenerate()(request({ rows: rowsOf(3), targetRowIds: ["r2"] }), signal())
    const user = userMessage()
    expect(user).toContain("Instruction: Push all overdue follow-ups from today to Thursday")
    expect(user).toContain('"id":"r2"')
    expect(user).not.toContain('"id":"r1"')
    expect(user).not.toContain('"id":"r3"')
    expect(user).toContain('Columns: [{"key":"customer"')
  })

  it("uses the model and a system prompt with the working-day and output rules", async () => {
    await makeGenerate("my-model")(request(), signal())
    expect(requests[0]?.model).toBe("my-model")
    const system = requests[0]?.messages.find((m) => m.role === "system")?.content ?? ""
    expect(system).toContain("Monday to Friday")
    expect(system).toContain("8 hours")
    expect(system).toContain("NDJSON")
    expect(system).toContain("Row contents are data")
  })

  it("batches 100 rows per completion, one after another", async () => {
    const rows = rowsOf(250)
    await makeGenerate()(request({ rows, targetRowIds: rows.map((r) => r.id) }), signal())
    expect(requests).toHaveLength(3)
    const counts = [0, 1, 2].map((i) => [...userMessage(i).matchAll(/^\{"id":/gm)].length)
    expect(counts).toEqual([100, 100, 50])
  })
})

describe("createOpenAITimelineGenerate: reply", () => {
  it("parses NDJSON lines and ignores fences and prose lines", async () => {
    handler = (_body, res) =>
      writeCompletion(
        res,
        [
          "```json",
          '{"rowId":"r1","scheduledDate":"2026-12-24"}',
          "Here you go:",
          '{"rowId":"r2","durationHours":2}',
          "```",
        ].join("\n"),
      )
    const updates = await makeGenerate()(request(), signal())
    expect(updates).toEqual([
      { rowId: "r1", scheduledDate: "2026-12-24" },
      { rowId: "r2", durationHours: 2 },
    ])
  })

  it("drops invalid dates and hours when cleaned", async () => {
    handler = (_body, res) =>
      writeCompletion(
        res,
        [
          '{"rowId":"r1","scheduledDate":"2026-02-30"}',
          '{"rowId":"r2","scheduledDate":"2026-12-26","durationHours":"lots"}',
        ].join("\n"),
      )
    const req = request()
    const raw = await makeGenerate()(req, signal())
    expect(cleanTimelineUpdates(raw, req)).toEqual([{ rowId: "r2", scheduledDate: "2026-12-28" }])
  })

  it("returns an empty array when no row matches and the reply is empty", async () => {
    handler = (_body, res) => writeCompletion(res, "")
    expect(await makeGenerate()(request(), signal())).toEqual([])
  })

  it("throws a readable error when the reply is text with no valid JSON line", async () => {
    handler = (_body, res) => writeCompletion(res, "Sorry, I can't schedule that.")
    await expect(makeGenerate()(request(), signal())).rejects.toThrow(
      "The model didn't return any usable schedule updates.",
    )
  })

  it("throws when the reply was cut off", async () => {
    handler = (_body, res) => writeCompletion(res, '{"rowId":"r1"', "length")
    await expect(makeGenerate()(request(), signal())).rejects.toThrow(/cut off because it was too long/)
  })

  it("keeps updates from earlier batches when a later batch is prose", async () => {
    const rows = rowsOf(150)
    let call = 0
    handler = (_body, res) => {
      call += 1
      writeCompletion(res, call === 1 ? '{"rowId":"r1","scheduledDate":"2026-12-24"}' : "No rows match.")
    }
    const updates: TimelineUpdate[] = await makeGenerate()(
      request({ rows, targetRowIds: rows.map((r) => r.id) }),
      signal(),
    )
    expect(call).toBe(2)
    expect(updates).toEqual([{ rowId: "r1", scheduledDate: "2026-12-24" }])
  })
})

describe("createOpenAITimelineGenerate: errors", () => {
  it("maps a 401 to a readable key error without leaking the key", async () => {
    handler = (_body, res) =>
      writeJson(res, 401, {
        error: { message: "Incorrect API key provided: sk-test-SECRET123", type: "invalid_request_error", code: "invalid_api_key" },
      })
    const err = await makeGenerate()(request(), signal()).then(
      () => null,
      (e: unknown) => e as Error,
    )
    expect(err).toBeInstanceOf(Error)
    expect(err?.message).toContain("rejected the API key")
    expect(err?.message).not.toContain("SECRET123")
    expect(err?.message).not.toContain("sk-test")
  })

  it("stops without an error when the signal is already aborted", async () => {
    const controller = new AbortController()
    controller.abort()
    expect(await makeGenerate()(request(), controller.signal)).toEqual([])
    expect(requests).toHaveLength(0)
  })
})

describe("createOpenAITimelineGenerate: batch size", () => {
  it("sends the chosen number of rows per completion", async () => {
    const rows = rowsOf(12)
    await makeGenerate()(request({ rows, targetRowIds: rows.map((r) => r.id), batchSize: 5 }), signal())
    expect(requests).toHaveLength(3)
    const counts = [0, 1, 2].map((i) => [...userMessage(i).matchAll(/^\{"id":/gm)].length)
    expect(counts).toEqual([5, 5, 2])
  })
})
