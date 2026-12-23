import { afterEach, describe, expect, it, vi } from "vitest"
import { createApp } from "./app.js"
import { buildCatalog, type ModelCatalog } from "./models.js"
import { createRateLimiter } from "./rate-limit.js"
import { parseClientOrigins, parseRateLimit } from "./configure.js"
import type { Generate } from "./generate.js"
import type { AgentFillRequest } from "./types.js"
import type { AgentTimelineRequest } from "./types.js"
import type { AgentWorkflowRequest } from "./workflow-types.js"
import type { GenerateTimeline } from "./timeline.js"
import type { GenerateWorkflow } from "./workflow.js"

const KEYED: ModelCatalog = buildCatalog({ OPENAI_API_KEY: "k" })
const FILL = { prompt: "Mark", rows: [{ id: "r1", cells: { status: "open" } }], targetRowIds: ["r1"], targetColumnKeys: ["status"] }
const TIMELINE = {
  prompt: "Move to Thursday",
  today: "2026-12-23",
  rows: [{ id: "r1", cells: {}, scheduledDate: "2026-12-23", durationHours: 2 }],
  targetRowIds: ["r1"],
}
const WORKFLOW = {
  prompt: "Connect a to b",
  workflow: { nodes: [], edges: [] },
  selectedNodeIds: [],
  columns: [],
}

afterEach(() => {
  vi.restoreAllMocks()
})

function post(app: ReturnType<typeof createApp>, path: string, body: unknown, headers: Record<string, string> = {}) {
  return app.request(path, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  })
}

describe("GET /api/models", () => {
  it("lists the models with availability and no keys", async () => {
    const app = createApp(async function* () {}, undefined, undefined, { catalog: KEYED })
    const res = await app.request("/api/models")
    const body = (await res.json()) as { models: { id: string; available: boolean }[]; defaultModel: string; mock: boolean }
    expect(body.mock).toBe(false)
    expect(body.defaultModel).toBe("gpt-6-luna")
    expect(body.models.map((m) => [m.id, m.available])).toEqual([
      ["gpt-6-luna", true],
      ["claude-haiku-5-5", false],
      ["gemini-3.5-flash-lite", false],
    ])
    expect(JSON.stringify(body)).not.toContain("sk-")
  })

  it("marks everything available with the mock when no key is set", async () => {
    const res = await createApp(async function* () {}).request("/api/models")
    const body = (await res.json()) as { mock: boolean; models: { available: boolean }[] }
    expect(body.mock).toBe(true)
    expect(body.models.every((m) => m.available)).toBe(true)
  })
})

describe("run options on each run route", () => {
  it("passes a known model and batch size to the fill generator", async () => {
    let seen: AgentFillRequest | undefined
    const generate: Generate = async function* (req) {
      seen = req
    }
    const res = await post(createApp(generate, undefined, undefined, { catalog: KEYED }), "/api/agent-fill", {
      ...FILL,
      model: "gpt-6-luna",
      batchSize: 10,
    })
    expect(res.status).toBe(200)
    await res.text()
    expect(seen?.model).toBe("gpt-6-luna")
    expect(seen?.batchSize).toBe(10)
  })

  it("passes model and batch size to the timeline and workflow generators", async () => {
    let timeline: AgentTimelineRequest | undefined
    let workflow: AgentWorkflowRequest | undefined
    const generateTimeline: GenerateTimeline = async (req) => {
      timeline = req
      return []
    }
    const generateWorkflow: GenerateWorkflow = async (req) => {
      workflow = req
      return []
    }
    const app = createApp(async function* () {}, generateTimeline, generateWorkflow, { catalog: KEYED })
    expect((await post(app, "/api/agent-timeline", { ...TIMELINE, batchSize: 5 })).status).toBe(200)
    expect((await post(app, "/api/agent-workflow", { ...WORKFLOW, model: "gpt-6-luna" })).status).toBe(200)
    expect(timeline?.batchSize).toBe(5)
    expect(workflow?.model).toBe("gpt-6-luna")
  })

  it("lists the known models when the model is unknown", async () => {
    const res = await post(createApp(async function* () {}, undefined, undefined, { catalog: KEYED }), "/api/agent-fill", {
      ...FILL,
      model: "gpt-9",
    })
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({
      error: 'Unknown model "gpt-9". Known models: gpt-6-luna, claude-haiku-5-5, gemini-3.5-flash-lite.',
    })
  })

  it("names the key a known model needs when it has none", async () => {
    const res = await post(createApp(async function* () {}, undefined, undefined, { catalog: KEYED }), "/api/agent-workflow", {
      ...WORKFLOW,
      model: "claude-haiku-5-5",
    })
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: "Claude Haiku 5.5 needs ANTHROPIC_API_KEY on the server." })
  })

  it.each([4, 51, 10.5, "10"])("rejects batch size %j", async (batchSize) => {
    const res = await post(createApp(async function* () {}), "/api/agent-timeline", { ...TIMELINE, batchSize })
    expect(res.status).toBe(400)
    expect(await res.json()).toEqual({ error: "Batch size must be from 5 to 50." })
  })

  it("accepts the batch size limits 5 and 50", async () => {
    for (const batchSize of [5, 50]) {
      const res = await post(createApp(async function* () {}), "/api/agent-fill", { ...FILL, batchSize })
      expect(res.status).toBe(200)
      await res.text()
    }
  })
})

describe("CORS", () => {
  const origin = (headers: Headers) => headers.get("access-control-allow-origin")

  it("allows the default client origin", async () => {
    const res = await createApp(async function* () {}).request("/api/health", { headers: { origin: "http://localhost:5173" } })
    expect(origin(res.headers)).toBe("http://localhost:5173")
  })

  it("does not echo an origin that is not listed", async () => {
    const app = createApp(async function* () {}, undefined, undefined, {
      clientOrigins: parseClientOrigins("https://ops.example.com"),
    })
    const res = await app.request("/api/health", { headers: { origin: "https://evil.example.net" } })
    expect(origin(res.headers)).toBeNull()
  })

  it("accepts a list with trailing slashes tolerated", () => {
    expect(parseClientOrigins(" https://a.example.com/ , https://b.example.com ")).toEqual([
      "https://a.example.com",
      "https://b.example.com",
    ])
    expect(parseClientOrigins(undefined)).toEqual(["http://localhost:5173"])
  })

  it("allows any origin only when the value is exactly *", async () => {
    expect(parseClientOrigins("*")).toEqual(["*"])
    expect(parseClientOrigins("*.example.com")).toEqual(["*.example.com"])
    const app = createApp(async function* () {}, undefined, undefined, { clientOrigins: ["*"] })
    const res = await app.request("/api/health", { headers: { origin: "https://anything.test" } })
    expect(origin(res.headers)).toBe("*")
  })
})

describe("body size, unknown routes and server errors", () => {
  it("answers 413 with a readable JSON body above 10 MB", async () => {
    const big = JSON.stringify({ ...FILL, prompt: "x".repeat(11 * 1024 * 1024) })
    const res = await post(createApp(async function* () {}), "/api/agent-fill", big)
    expect(res.status).toBe(413)
    expect(await res.json()).toEqual({ error: "Request body is too large. The limit is 10 MB." })
  })

  it("answers an unknown /api route with JSON 404", async () => {
    const res = await createApp(async function* () {}).request("/api/nope")
    expect(res.status).toBe(404)
    expect(await res.json()).toEqual({ error: "Not found." })
  })

  it("answers a thrown error with a JSON 500 that hides the internals", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {})
    const broken = {
      ...KEYED,
      response() {
        throw new Error("secret internals at /srv/app/keys.ts")
      },
    }
    const res = await createApp(async function* () {}, undefined, undefined, { catalog: broken }).request("/api/models")
    expect(res.status).toBe(500)
    const text = await res.text()
    expect(JSON.parse(text)).toEqual({ error: "Internal server error." })
    expect(text).not.toContain("secret")
  })
})

describe("rate limit", () => {
  function limited(perMinute: number, clock: { now: number }, trustProxy = false) {
    return createApp(async function* () {}, undefined, undefined, {
      rateLimitPerMinute: perMinute,
      clock: () => clock.now,
      trustProxy,
    })
  }

  it("answers 429 with Retry-After once a client is over the limit, and resets after the minute", async () => {
    const clock = { now: 1_000_000 }
    const app = limited(2, clock)
    const ip = { "x-forwarded-for": "203.0.113.9" }
    expect((await post(app, "/api/agent-settings", { prompt: "x" }, ip)).status).toBe(400)
    expect((await post(app, "/api/agent-settings", { prompt: "x" }, ip)).status).toBe(400)
    clock.now += 10_000
    const blocked = await post(app, "/api/agent-settings", { prompt: "x" }, ip)
    expect(blocked.status).toBe(429)
    expect(blocked.headers.get("retry-after")).toBe("50")
    expect(await blocked.json()).toEqual({ error: "Too many requests. Wait 50 seconds and try again." })
    clock.now += 50_000
    expect((await post(app, "/api/agent-settings", { prompt: "x" }, ip)).status).toBe(400)
  })

  it("does not limit GET requests", async () => {
    const app = limited(1, { now: 0 })
    expect((await app.request("/api/health")).status).toBe(200)
    expect((await app.request("/api/health")).status).toBe(200)
  })

  it("is off when the limit is 0", async () => {
    const app = limited(0, { now: 0 })
    for (let i = 0; i < 5; i++) expect((await post(app, "/api/agent-settings", { prompt: "" })).status).toBe(400)
  })

  it("keys on the socket, so a forged forwarded header does not get round the limit", async () => {
    const clock = { now: 0 }
    const app = limited(1, clock)
    expect((await post(app, "/api/agent-settings", { prompt: "x" }, { "x-forwarded-for": "1.1.1.1" })).status).toBe(400)
    expect((await post(app, "/api/agent-settings", { prompt: "x" }, { "x-forwarded-for": "2.2.2.2" })).status).toBe(429)
  })

  it("uses the last forwarded entry when the proxy is trusted", async () => {
    const clock = { now: 0 }
    const app = limited(1, clock, true)
    expect((await post(app, "/api/agent-settings", { prompt: "x" }, { "x-forwarded-for": "9.9.9.9, 5.5.5.5" })).status).toBe(400)
    expect((await post(app, "/api/agent-settings", { prompt: "x" }, { "x-forwarded-for": "7.7.7.7, 5.5.5.5" })).status).toBe(429)
  })
})

describe("createRateLimiter", () => {
  it("caps the total across clients at ten times the per-client limit", () => {
    const limiter = createRateLimiter(2)
    let blocked = 0
    for (let i = 0; i < 25; i++) {
      if (limiter.hit(`client-${i}`, 0) !== undefined) blocked++
    }
    expect(blocked).toBe(5)
  })

  it("forgets windows that have ended, so memory stays bounded", () => {
    const limiter = createRateLimiter(1)
    for (let i = 0; i < 100; i++) limiter.hit(`ip-${i}`, 0)
    // A later hit sweeps the expired windows and the same clients can post again.
    expect(limiter.hit("ip-0", 61_000)).toBeUndefined()
  })

  it("rounds Retry-After up to whole seconds, at least 1", () => {
    const limiter = createRateLimiter(1)
    limiter.hit("a", 0)
    expect(limiter.hit("a", 59_999)).toBe(1)
  })
})

describe("option parsing", () => {
  it("reads RATE_LIMIT_PER_MINUTE and falls back to 60", () => {
    expect(parseRateLimit(undefined)).toBe(60)
    expect(parseRateLimit("0")).toBe(0)
    expect(parseRateLimit("120")).toBe(120)
    expect(parseRateLimit("lots")).toBe(60)
    expect(parseRateLimit("-1")).toBe(60)
  })
})
