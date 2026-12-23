import { afterEach, describe, expect, it, vi } from "vitest"
import { createApp } from "./app.js"
import type { Generate } from "./generate.js"
import type { AgentFillRequest, CellUpdate } from "./types.js"

const validBody: AgentFillRequest = {
  prompt: "Mark overdue invoices",
  rows: [
    { id: "r1", cells: { status: "open" } },
    { id: "r2", cells: { status: "open" } },
  ],
  targetRowIds: ["r1", "r2"],
  targetColumnKeys: ["status"],
}

interface SseEvent {
  event: string
  data: unknown
}

/** Parses an SSE body into events. Data is JSON-parsed when it is valid JSON. */
function parseSse(text: string): SseEvent[] {
  return text
    .split("\n\n")
    .filter((block) => block.trim() !== "")
    .map((block) => {
      let event = "message"
      let data = ""
      for (const line of block.split("\n")) {
        if (line.startsWith("event:")) event = line.slice("event:".length).trim()
        if (line.startsWith("data:")) data += line.slice("data:".length).trim()
      }
      return { event, data: JSON.parse(data) as unknown }
    })
}

async function fillRequest(body: unknown): Promise<Response> {
  return createApp(fakeGenerate([])).request("/api/agent-fill", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  })
}

function fakeGenerate(updates: CellUpdate[]): Generate {
  return async function* () {
    for (const update of updates) yield update
  }
}

afterEach(() => {
  vi.restoreAllMocks()
})

describe("POST /api/agent-fill: streaming", () => {
  it("streams cell-update events then done", async () => {
    const updates: CellUpdate[] = [
      { rowId: "r1", columnKey: "status", value: "overdue" },
      { rowId: "r2", columnKey: "status", value: "paid" },
    ]
    const app = createApp(fakeGenerate(updates))
    const res = await app.request("/api/agent-fill", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(validBody),
    })

    expect(res.status).toBe(200)
    expect(res.headers.get("content-type")).toContain("text/event-stream")
    expect(parseSse(await res.text())).toEqual([
      { event: "cell-update", data: updates[0] },
      { event: "cell-update", data: updates[1] },
      { event: "done", data: {} },
    ])
  })

  it("passes the parsed request and an AbortSignal to the generator", async () => {
    const seen: { req?: AgentFillRequest; signal?: AbortSignal } = {}
    const app = createApp(async function* (req, signal) {
      seen.req = req
      seen.signal = signal
    })
    const res = await app.request("/api/agent-fill", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...validBody, columns: [{ key: "status", label: "Status", type: "text" }] }),
    })
    await res.text()

    expect(seen.req?.columns).toEqual([{ key: "status", label: "Status", type: "text" }])
    expect(seen.req?.targetRowIds).toEqual(["r1", "r2"])
    expect(seen.signal).toBeInstanceOf(AbortSignal)
  })

  it("sends an error event and no done when the generator throws", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {})
    const app = createApp(async function* () {
      yield { rowId: "r1", columnKey: "status", value: "ok" }
      throw new Error("The model didn't return any usable cell values.")
    })
    const res = await app.request("/api/agent-fill", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(validBody),
    })

    expect(res.status).toBe(200)
    const events = parseSse(await res.text())
    expect(events).toEqual([
      { event: "cell-update", data: { rowId: "r1", columnKey: "status", value: "ok" } },
      {
        event: "error",
        data: { error: "Agent fill failed: The model didn't return any usable cell values." },
      },
    ])
    expect(events.some((e) => e.event === "done")).toBe(false)
    expect(consoleError).toHaveBeenCalled()
  })

  it("aborts the generator's signal when the client disconnects, without logging an error", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {})
    let aborted = false
    const app = createApp(async function* (_req, signal) {
      yield { rowId: "r1", columnKey: "status", value: "first" }
      // The client may already have gone away while this generator was between yields.
      await new Promise<void>((resolve) => {
        if (signal.aborted) return resolve()
        signal.addEventListener("abort", () => resolve(), { once: true })
      })
      aborted = signal.aborted
    })

    const clientAbort = new AbortController()
    const res = await app.request("/api/agent-fill", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(validBody),
      signal: clientAbort.signal,
    })
    const reader = res.body!.getReader()
    const first = await reader.read()
    expect(new TextDecoder().decode(first.value)).toContain("first")

    clientAbort.abort()
    await reader.cancel().catch(() => {})

    const deadline = Date.now() + 2000
    while (!aborted && Date.now() < deadline) await new Promise((r) => setTimeout(r, 5))
    expect(aborted).toBe(true)
    expect(consoleError).not.toHaveBeenCalledWith("agent-fill failed:", expect.anything())
  })
})

describe("POST /api/agent-fill: validation (400 before any stream)", () => {
  it("rejects invalid JSON", async () => {
    const res = await fillRequest("{not json")
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: "Request body must be valid JSON." })
  })

  it("rejects an empty prompt", async () => {
    const res = await fillRequest({ ...validBody, prompt: "   " })
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: "prompt must be a non-empty string." })
  })

  it("rejects a row without an id", async () => {
    const res = await fillRequest({ ...validBody, rows: [{ cells: {} }] })
    expect(res.status).toBe(400)
    expect(((await res.json()) as { error: string }).error).toContain("rows[0] must have a string id.")
  })

  it("rejects more than 5000 target cells", async () => {
    const targetRowIds = Array.from({ length: 100 }, (_, i) => `r${i}`)
    const targetColumnKeys = Array.from({ length: 51 }, (_, i) => `c${i}`)
    const res = await fillRequest({ ...validBody, targetRowIds, targetColumnKeys })
    expect(res.status).toBe(400)
    expect(((await res.json()) as { error: string }).error).toContain("Too many target cells (5100)")
  })

  it("rejects columns that is not an array", async () => {
    const res = await fillRequest({ ...validBody, columns: "status" })
    expect(res.status).toBe(400)
    expect(((await res.json()) as { error: string }).error).toContain("columns must be an array")
  })

  it("rejects a column with an unknown type", async () => {
    const res = await fillRequest({ ...validBody, columns: [{ key: "status", label: "Status", type: "date" }] })
    expect(res.status).toBe(400)
    expect(((await res.json()) as { error: string }).error).toContain("columns[0].type")
  })

  it("rejects a column without a string label", async () => {
    const res = await fillRequest({ ...validBody, columns: [{ key: "status", label: 3, type: "text" }] })
    expect(res.status).toBe(400)
    expect(((await res.json()) as { error: string }).error).toContain("columns[0].label must be a string.")
  })

  it("accepts a valid columns array", async () => {
    const res = await fillRequest({
      ...validBody,
      columns: [
        { key: "status", label: "Status", type: "text" },
        { key: "amount", label: "Amount", type: "currency" },
      ],
    })
    expect(res.status).toBe(200)
    await res.text()
  })
})
