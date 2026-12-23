import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { batchRows, coerceCellValue, createOpenAIGenerate, describeProviderError } from "./openai.js"
import { createLlmPool } from "./llm.js"
import type { Generate } from "./generate.js"
import type { AgentFillRequest, CellUpdate, OpsRow } from "./types.js"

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

function writeEvent(res: ServerResponse, choice: Record<string, unknown>): void {
  const payload = { id: "c1", object: "chat.completion.chunk", created: 0, model: "fake", choices: [{ index: 0, ...choice }] }
  res.write(`data: ${JSON.stringify(payload)}\n\n`)
}

/** Streams `content` as deltas of `pieceSize` characters, so lines are split mid-way. */
function writeStream(res: ServerResponse, content: string, finish: string = "stop", pieceSize = 7): void {
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" })
  for (let i = 0; i < content.length; i += pieceSize) {
    writeEvent(res, { delta: { content: content.slice(i, i + pieceSize) }, finish_reason: null })
  }
  writeEvent(res, { delta: {}, finish_reason: finish })
  res.write("data: [DONE]\n\n")
  res.end()
}

function writeJson(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json" })
  res.end(JSON.stringify(body))
}

/** Default fake model: for each row id in the batch and each target column, writes one line. */
function modelReply(body: ChatBody): string {
  const user = body.messages.find((m) => m.role === "user")?.content ?? ""
  const columns = JSON.parse(/Target columns: (\[.*\])/.exec(user)?.[1] ?? "[]") as string[]
  const rowIds = [...user.matchAll(/^\{"id":"([^"]+)"/gm)].map((m) => m[1] ?? "")
  return rowIds
    .flatMap((rowId) => columns.map((columnKey) => JSON.stringify({ rowId, columnKey, value: `${columnKey}-${rowId}` })))
    .join("\n")
    .concat("\n")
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
  handler = (body, res) => writeStream(res, modelReply(body))
  vi.spyOn(console, "error").mockImplementation(() => {})
})

// ---- Helpers ------------------------------------------------------------------------

function makeGenerate(model = "fake-model"): Generate {
  return createOpenAIGenerate(testPool(model))
}

/** A pool whose OpenAI entry is the fake server's model. */
function testPool(model: string, url = baseURL) {
  return createLlmPool({ OPENAI_API_KEY: "sk-test-SECRET123", OPENAI_BASE_URL: url, OPENAI_MODEL: model }, { maxRetries: 0 })
}

async function collect(gen: AsyncIterable<CellUpdate>): Promise<CellUpdate[]> {
  const out: CellUpdate[] = []
  for await (const update of gen) out.push(update)
  return out
}

function rowsOf(n: number, prefix = "r"): OpsRow[] {
  return Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, cells: { status: "open", amount: String(i) } }))
}

function request(overrides: Partial<AgentFillRequest>): AgentFillRequest {
  return {
    prompt: "Mark each row as checked",
    rows: rowsOf(2),
    targetRowIds: ["r0", "r1"],
    targetColumnKeys: ["status"],
    ...overrides,
  }
}

// ---- Tests --------------------------------------------------------------------------

describe("helpers", () => {
  it("coerces strings, finite numbers and booleans, and drops everything else", () => {
    expect(coerceCellValue("hi")).toBe("hi")
    expect(coerceCellValue("")).toBe("")
    expect(coerceCellValue(42)).toBe("42")
    expect(coerceCellValue(1234.5)).toBe("1234.5")
    expect(coerceCellValue(true)).toBe("true")
    expect(coerceCellValue(false)).toBe("false")
    expect(coerceCellValue(null)).toBeNull()
    expect(coerceCellValue(NaN)).toBeNull()
    expect(coerceCellValue({ a: 1 })).toBeNull()
    expect(coerceCellValue([1])).toBeNull()
  })

  it("batches rows to at most ~100 cells, with at least one row per batch", () => {
    expect(batchRows(rowsOf(120), 2).map((b) => b.length)).toEqual([50, 50, 20])
    expect(batchRows(rowsOf(3), 1).map((b) => b.length)).toEqual([3])
    expect(batchRows(rowsOf(3), 250).map((b) => b.length)).toEqual([1, 1, 1])
    expect(batchRows([], 2)).toEqual([])
  })
})

describe("createOpenAIGenerate", () => {
  it("streams updates for every target cell from a fake reply", async () => {
    const updates = await collect(makeGenerate()(request({ targetColumnKeys: ["status", "amount"] }), new AbortController().signal))
    expect(updates).toEqual([
      { rowId: "r0", columnKey: "status", value: "status-r0" },
      { rowId: "r0", columnKey: "amount", value: "amount-r0" },
      { rowId: "r1", columnKey: "status", value: "status-r1" },
      { rowId: "r1", columnKey: "amount", value: "amount-r1" },
    ])
    expect(requests).toHaveLength(1)
    expect(requests[0]?.model).toBe("fake-model")
    expect(requests[0]?.stream).toBe(true)
  })

  it("sends only target rows, and includes column labels and types when given", async () => {
    await collect(
      makeGenerate()(
        request({
          rows: rowsOf(3),
          targetRowIds: ["r1"],
          columns: [
            { key: "status", label: "Status", type: "text" },
            { key: "other", label: "Other", type: "text" },
          ],
        }),
        new AbortController().signal,
      ),
    )
    const user = requests[0]?.messages.find((m) => m.role === "user")?.content ?? ""
    expect(user).toContain('"id":"r1"')
    expect(user).not.toContain('"id":"r0"')
    expect(user).not.toContain('"id":"r2"')
    expect(user).toContain('Column details: [{"key":"status","label":"Status","type":"text"}]')
    expect(user).not.toContain('"key":"other"')
  })

  it("batches a large selection into sequential completions of about 100 cells", async () => {
    const updates = await collect(
      makeGenerate()(request({ rows: rowsOf(120), targetRowIds: rowsOf(120).map((r) => r.id), targetColumnKeys: ["status", "amount"] }), new AbortController().signal),
    )
    expect(requests).toHaveLength(3)
    const rowCounts = requests.map((r) => [...(r.messages[1]?.content ?? "").matchAll(/^\{"id":/gm)].length)
    expect(rowCounts).toEqual([50, 50, 20])
    expect(updates).toHaveLength(240)
  })

  it("handles markdown fences, out-of-target cells, number coercion, duplicates and bad lines", async () => {
    handler = (_body, res) =>
      writeStream(
        res,
        [
          "```json",
          '{"rowId":"r0","columnKey":"status","value":"Paid"}',
          '{"rowId":"r0","columnKey":"status","value":"Duplicate"}',
          '{"rowId":"ghost","columnKey":"status","value":"not a row"}',
          '{"rowId":"r0","columnKey":"secret","value":"not a column"}',
          '{"rowId":"r0","columnKey":"amount","value":1234.5}',
          '{"rowId":"r1","columnKey":"flag","value":true}',
          '{"rowId":"r1","columnKey":"flag","value":null}',
          '{"rowId":"r1","columnKey":"status","value":{"nested":1}}',
          "",
          "this is not json",
          "```",
          "",
        ].join("\r\n"),
      )

    const updates = await collect(
      makeGenerate()(request({ targetColumnKeys: ["status", "amount", "flag"] }), new AbortController().signal),
    )
    expect(updates).toEqual([
      { rowId: "r0", columnKey: "status", value: "Paid" },
      { rowId: "r0", columnKey: "amount", value: "1234.5" },
      { rowId: "r1", columnKey: "flag", value: "true" },
    ])
  })

  it("keeps the final unterminated line", async () => {
    handler = (_body, res) => writeStream(res, '{"rowId":"r0","columnKey":"status","value":"last"}')
    const updates = await collect(makeGenerate()(request({ targetRowIds: ["r0"] }), new AbortController().signal))
    expect(updates).toEqual([{ rowId: "r0", columnKey: "status", value: "last" }])
  })

  it("throws a readable error when the model returns no usable values", async () => {
    handler = (_body, res) => writeStream(res, "I'm sorry, I can't help with that.\n")
    await expect(collect(makeGenerate()(request({}), new AbortController().signal))).rejects.toThrow(
      "The model didn't return any usable cell values.",
    )
  })

  it("throws when finish_reason is length, after sending the updates it already had", async () => {
    handler = (_body, res) =>
      writeStream(res, '{"rowId":"r0","columnKey":"status","value":"ok"}\n{"rowId":"r1","columnKey":"status"', "length")
    const seen: CellUpdate[] = []
    const gen = makeGenerate()(request({}), new AbortController().signal)
    await expect(
      (async () => {
        for await (const update of gen) seen.push(update)
      })(),
    ).rejects.toThrow(/cut off because it was too long/)
    expect(seen).toEqual([{ rowId: "r0", columnKey: "status", value: "ok" }])
  })

  it("throws when finish_reason is content_filter", async () => {
    handler = (_body, res) => writeStream(res, "", "content_filter")
    await expect(collect(makeGenerate()(request({}), new AbortController().signal))).rejects.toThrow(
      /content filter/,
    )
  })

  it("maps a 401 to a readable key error without leaking the key", async () => {
    handler = (_body, res) =>
      writeJson(res, 401, {
        error: { message: "Incorrect API key provided: sk-test-SECRET123", type: "invalid_request_error", code: "invalid_api_key" },
      })
    const err = await collect(makeGenerate()(request({}), new AbortController().signal)).then(
      () => null,
      (e: unknown) => e as Error,
    )
    expect(err).toBeInstanceOf(Error)
    expect(err?.message).toContain("rejected the API key")
    expect(err?.message).toContain("OPENAI_API_KEY")
    expect(err?.message).not.toContain("SECRET123")
    expect(err?.message).not.toContain("sk-test")
  })

  it("maps a 404 to a message that names the model", async () => {
    handler = (_body, res) => writeJson(res, 404, { error: { message: "The model does not exist", type: "invalid_request_error" } })
    await expect(collect(makeGenerate("fake-model-x")(request({}), new AbortController().signal))).rejects.toThrow(
      'The AI provider doesn\'t know the model "fake-model-x".',
    )
  })

  it("maps a 429 to a rate limit or quota message", async () => {
    handler = (_body, res) => writeJson(res, 429, { error: { message: "Quota exceeded", type: "insufficient_quota" } })
    await expect(collect(makeGenerate()(request({}), new AbortController().signal))).rejects.toThrow(/rate limit/)
  })

  it("maps a connection failure to a reachability message", async () => {
    const closed = createServer()
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve))
    const { port } = closed.address() as AddressInfo
    await new Promise<void>((resolve) => closed.close(() => resolve()))
    const gen = createOpenAIGenerate(testPool("fake-model", `http://127.0.0.1:${port}/v1`))
    await expect(collect(gen(request({}), new AbortController().signal))).rejects.toThrow("Can't reach the AI provider")
  })

  it("stops without an error when the signal aborts mid-stream", async () => {
    handler = (_body, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" })
      writeEvent(res, { delta: { content: '{"rowId":"r0","columnKey":"status","value":"first"}\n' }, finish_reason: null })
      // Never ends the response: only the client abort can finish this request.
    }
    const controller = new AbortController()
    const seen: CellUpdate[] = []
    for await (const update of makeGenerate()(request({ targetRowIds: ["r0"] }), controller.signal)) {
      seen.push(update)
      controller.abort()
    }
    expect(seen).toEqual([{ rowId: "r0", columnKey: "status", value: "first" }])
  })
})

describe("dropped connection", () => {
  it("says the reply was interrupted", () => {
    const target = { keyEnv: "OPENAI_API_KEY", model: { id: "m", label: "m", provider: "openai" as const, available: true } }
    expect(describeProviderError(new TypeError("terminated"), target)).toContain("dropped before the reply finished")
  })
})

describe("batchRows with a chosen batch size", () => {
  const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `r${i}`, cells: {} }))

  it("uses the smaller of the batch size and the cell limit", () => {
    expect(batchRows(rows(12), 2, 5).map((b) => b.length)).toEqual([5, 5, 2])
    // 100 cells / 2 columns = 50 rows, so a 50 batch size changes nothing.
    expect(batchRows(rows(60), 2, 50).map((b) => b.length)).toEqual([50, 10])
  })

  it("keeps the cell limit when no batch size is given", () => {
    expect(batchRows(rows(60), 2).map((b) => b.length)).toEqual([50, 10])
  })
})
